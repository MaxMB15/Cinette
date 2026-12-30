// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

// Picture in picture on iOS. mpv draws each frame on the CPU, see
// `src/sw_render.rs`, and this hands it to AVKit as a sample buffer. AVKit
// owns the small window and its buttons. `src/ios.rs` calls the `mvp_ios_pip_*`
// functions at the end and hears back through the callbacks it registers.
//
// The app needs iOS 17.5, so the checks for 15 always pass. They're for the
// package, which still declares iOS 13.

import AVFoundation
import AVKit
import UIKit

typealias MvpPipEventCallback = @convention(c) (Int32) -> Void
typealias MvpPipSizeCallback = @convention(c) (Int32, Int32) -> Void
/// Draws a frame into the pixels, whose rows are that many bytes apart.
typealias MvpPipDraw = @convention(c) (UnsafeMutableRawPointer?, UnsafeMutableRawPointer, Int) ->
  Bool

/// Sent to Rust. The raw values are shared with `ios.rs`.
enum MvpPipEvent: Int32 {
  /// The viewer came back to the app with it.
  case returned = 0
  case closed = 1
  case failed = 2
}

/// Shows the frames where the video was. AVKit takes them from its layer.
private final class PipSourceView: UIView {
  override class var layerClass: AnyClass { AVSampleBufferDisplayLayer.self }
  var displayLayer: AVSampleBufferDisplayLayer { layer as! AVSampleBufferDisplayLayer }
}

/// Turns what mpv draws into sample buffers. Only Rust's drawing thread uses
/// it, apart from `layer`.
@available(iOS 15.0, *)
private final class PipFrames {
  private let lock = NSLock()
  private var target: AVSampleBufferDisplayLayer?
  private var pool: CVPixelBufferPool?
  private var poolSize = (0, 0)

  /// The layer the frames go to.
  var layer: AVSampleBufferDisplayLayer? {
    get { lock.withLock { target } }
    set { lock.withLock { target = newValue } }
  }

  func show(width: Int, height: Int, draw: (UnsafeMutableRawPointer, Int) -> Bool) {
    guard let layer, let buffer = pixelBuffer(width, height) else { return }
    CVPixelBufferLockBaseAddress(buffer, [])
    let drawn =
      CVPixelBufferGetBaseAddress(buffer).map { draw($0, CVPixelBufferGetBytesPerRow(buffer)) }
      ?? false
    CVPixelBufferUnlockBaseAddress(buffer, [])
    guard drawn, let sample = sampleBuffer(buffer) else { return }
    // iOS can throw its decoder away while the app is in the background.
    if layer.status == .failed || layer.requiresFlushToResumeDecoding { layer.flush() }
    layer.enqueue(sample)
  }

  private func pixelBuffer(_ width: Int, _ height: Int) -> CVPixelBuffer? {
    if pool == nil || poolSize != (width, height) {
      let attributes: [CFString: Any] = [
        kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_32BGRA,
        kCVPixelBufferWidthKey: width,
        kCVPixelBufferHeightKey: height,
        kCVPixelBufferIOSurfacePropertiesKey: [:] as CFDictionary,
        // What mpv asks for to draw fast.
        kCVPixelBufferBytesPerRowAlignmentKey: 64,
      ]
      pool = nil
      CVPixelBufferPoolCreate(nil, nil, attributes as CFDictionary, &pool)
      poolSize = (width, height)
    }
    guard let pool else { return nil }
    var buffer: CVPixelBuffer?
    CVPixelBufferPoolCreatePixelBuffer(nil, pool, &buffer)
    if let buffer {
      // mpv leaves the fourth byte of a pixel undefined.
      CVBufferSetAttachment(
        buffer, kCVImageBufferAlphaChannelIsOpaque, kCFBooleanTrue, .shouldPropagate)
    }
    return buffer
  }

  private func sampleBuffer(_ buffer: CVPixelBuffer) -> CMSampleBuffer? {
    var format: CMVideoFormatDescription?
    CMVideoFormatDescriptionCreateForImageBuffer(
      allocator: nil, imageBuffer: buffer, formatDescriptionOut: &format)
    guard let format else { return nil }
    var timing = CMSampleTimingInfo(
      duration: .invalid, presentationTimeStamp: CMClockGetTime(CMClockGetHostTimeClock()),
      decodeTimeStamp: .invalid)
    var sample: CMSampleBuffer?
    CMSampleBufferCreateReadyWithImageBuffer(
      allocator: nil, imageBuffer: buffer, formatDescription: format, sampleTiming: &timing,
      sampleBufferOut: &sample)
    // mpv keeps the time, so each frame shows as it comes.
    if let sample,
      let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: true)
        as? [NSMutableDictionary]
    {
      attachments.first?[kCMSampleAttachmentKey_DisplayImmediately] = true
    }
    return sample
  }
}

@available(iOS 15.0, *)
private let pipFrames = PipFrames()

/// Owns AVKit's controller. Only used on the main thread.
@available(iOS 15.0, *)
final class PipHost: NSObject {
  static let shared = PipHost()

  fileprivate var onEvent: MvpPipEventCallback?
  fileprivate var onSize: MvpPipSizeCallback?

  private var source: PipSourceView?
  private var controller: AVPictureInPictureController?
  private var timebase: CMTimebase?
  /// The video's width over its height.
  private var shape = 16.0 / 9.0
  private var started = false
  /// The viewer pressed the button that goes back to the app.
  private var returning = false
  /// The app ended it, so it has nothing to hear about that.
  private var closing = false

  private var duration = 0.0
  private var playing = false

  /// How long AVKit has to get ready, and the time between two tries.
  private static let patience = 5.0
  private static let retry = 0.1

  func open(shape: Double, paused: Bool) {
    tearDown()
    self.shape = shape
    playing = !paused
    started = false
    returning = false
    closing = false
    let view = PipSourceView()
    guard let place = MpvHost.shared.placePipSource(view, shape: shape) else {
      fail("there's no video to start from")
      return
    }
    view.frame = place
    view.isUserInteractionEnabled = false
    view.displayLayer.videoGravity = .resizeAspect
    CMTimebaseCreateWithSourceClock(
      allocator: nil, sourceClock: CMClockGetHostTimeClock(), timebaseOut: &timebase)
    view.displayLayer.controlTimebase = timebase
    source = view
    pipFrames.layer = view.displayLayer

    let controller = AVPictureInPictureController(
      contentSource: .init(sampleBufferDisplayLayer: view.displayLayer, playbackDelegate: self))
    controller.delegate = self
    self.controller = controller
    applyPlayback()
    start(controller, until: .now() + Self.patience)
  }

  /// Asks AVKit to start until it does. It says it's possible a moment before
  /// it is, and a start then does nothing and reports no error.
  private func start(_ controller: AVPictureInPictureController, until deadline: DispatchTime) {
    guard self.controller === controller, !started else { return }
    guard .now() < deadline else {
      fail("AVKit wasn't ready in time")
      return
    }
    if controller.isPictureInPicturePossible { controller.startPictureInPicture() }
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.retry) { [weak self] in
      self?.start(controller, until: deadline)
    }
  }

  /// Ends it, or clears up after it ended. The view AVKit shrinks the window
  /// into stays until that's done.
  func close() {
    closing = true
    if let controller, controller.isPictureInPictureActive {
      controller.stopPictureInPicture()
    } else {
      tearDown()
    }
  }

  private func tearDown() {
    pipFrames.layer = nil
    controller?.delegate = nil
    controller = nil
    source?.removeFromSuperview()
    source = nil
    timebase = nil
  }

  private func fail(_ why: String) {
    NSLog("[mpv] picture in picture: \(why)")
    onEvent?(MvpPipEvent.failed.rawValue)
  }

  /// Follows the video's frame in the page, and its shape, which the window
  /// takes from the view.
  func place() {
    guard let source, let place = MpvHost.shared.placePipSource(source, shape: shape),
      source.frame != place
    else { return }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    source.frame = place
    CATransaction.commit()
  }

  func setShape(_ shape: Double) {
    self.shape = shape
    place()
  }

  /// What Now Playing hears, which the window's own controls show too. A
  /// `duration` of 0 is a live stream.
  func updatePlayback(duration: Double, position: Double, playing: Bool) {
    self.duration = duration
    self.playing = playing
    if let timebase {
      CMTimebaseSetTime(timebase, time: CMTime(seconds: max(0, position), preferredTimescale: 600))
    }
    applyPlayback()
  }

  private func applyPlayback() {
    if let timebase { CMTimebaseSetRate(timebase, rate: playing ? 1 : 0) }
    guard let controller else { return }
    // Hides the skip buttons, which a live stream has no use for.
    controller.requiresLinearPlayback = duration <= 0
    controller.invalidatePlaybackState()
  }
}

@available(iOS 15.0, *)
extension PipHost: AVPictureInPictureControllerDelegate {
  func pictureInPictureControllerWillStartPictureInPicture(
    _ controller: AVPictureInPictureController
  ) {
    started = true
  }

  func pictureInPictureController(
    _ controller: AVPictureInPictureController, failedToStartPictureInPictureWithError error: Error
  ) {
    fail("\(error)")
  }

  func pictureInPictureController(
    _ controller: AVPictureInPictureController,
    restoreUserInterfaceForPictureInPictureStopWithCompletionHandler done: @escaping (Bool) -> Void
  ) {
    returning = true
    done(true)
  }

  func pictureInPictureControllerDidStopPictureInPicture(
    _ controller: AVPictureInPictureController
  ) {
    if closing {
      tearDown()
    } else {
      onEvent?((returning ? MvpPipEvent.returned : .closed).rawValue)
    }
  }
}

@available(iOS 15.0, *)
extension PipHost: AVPictureInPictureSampleBufferPlaybackDelegate {
  func pictureInPictureController(
    _ controller: AVPictureInPictureController, setPlaying playing: Bool
  ) {
    MpvHost.shared.sendRemote(playing ? .play : .pause)
  }

  func pictureInPictureControllerTimeRangeForPlayback(
    _ controller: AVPictureInPictureController
  ) -> CMTimeRange {
    guard duration > 0 else {
      return CMTimeRange(start: .negativeInfinity, duration: .positiveInfinity)
    }
    return CMTimeRange(start: .zero, duration: CMTime(seconds: duration, preferredTimescale: 600))
  }

  func pictureInPictureControllerIsPlaybackPaused(
    _ controller: AVPictureInPictureController
  ) -> Bool {
    !playing
  }

  func pictureInPictureController(
    _ controller: AVPictureInPictureController, didTransitionToRenderSize size: CMVideoDimensions
  ) {
    onSize?(size.width, size.height)
  }

  func pictureInPictureController(
    _ controller: AVPictureInPictureController, skipByInterval interval: CMTime,
    completion done: @escaping () -> Void
  ) {
    MpvHost.shared.sendRemote(.skip, interval.seconds)
    done()
  }
}

// MARK: C entry points called from ios.rs

@_cdecl("mvp_ios_pip_register")
func mvpIosPipRegister(_ event: MvpPipEventCallback?, _ size: MvpPipSizeCallback?) {
  guard #available(iOS 15.0, *) else { return }
  DispatchQueue.main.async {
    PipHost.shared.onEvent = event
    PipHost.shared.onSize = size
  }
}

@_cdecl("mvp_ios_pip_available")
func mvpIosPipAvailable() -> Bool {
  guard #available(iOS 15.0, *) else { return false }
  return AVPictureInPictureController.isPictureInPictureSupported()
}

@_cdecl("mvp_ios_pip_open")
func mvpIosPipOpen(_ shape: Double, _ paused: Bool) {
  guard #available(iOS 15.0, *) else { return }
  DispatchQueue.main.async { PipHost.shared.open(shape: shape, paused: paused) }
}

@_cdecl("mvp_ios_pip_close")
func mvpIosPipClose() {
  guard #available(iOS 15.0, *) else { return }
  DispatchQueue.main.async { PipHost.shared.close() }
}

@_cdecl("mvp_ios_pip_set_shape")
func mvpIosPipSetShape(_ shape: Double) {
  guard #available(iOS 15.0, *) else { return }
  DispatchQueue.main.async { PipHost.shared.setShape(shape) }
}

/// Shows a frame that `draw` fills in. Runs on Rust's drawing thread.
@_cdecl("mvp_ios_pip_frame")
func mvpIosPipFrame(
  _ width: Int32, _ height: Int32, _ context: UnsafeMutableRawPointer?, _ draw: MvpPipDraw
) {
  guard #available(iOS 15.0, *) else { return }
  pipFrames.show(width: Int(width), height: Int(height)) { pixels, stride in
    draw(context, pixels, stride)
  }
}
