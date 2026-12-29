// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

//! Finds a program in the guide the way `apps/player/src/lib/search.ts` finds
//! a channel: accents, capitals and the order of the words don't matter. It
//! doesn't put typos right.

use icu_normalizer::DecomposingNormalizerBorrowed;
use std::borrow::Cow;

/// Small letters without accents, so "Amélie" compares as "amelie".
fn fold(text: &str) -> Cow<'_, str> {
    if text.is_ascii() {
        // Most of a guide is, and needs a copy only for its capitals.
        return if text.bytes().any(|b| b.is_ascii_uppercase()) {
            Cow::Owned(text.to_ascii_lowercase())
        } else {
            Cow::Borrowed(text)
        };
    }
    let apart = DecomposingNormalizerBorrowed::new_nfd();
    let mut out = String::with_capacity(text.len());
    for c in apart.normalize(&text.to_lowercase()).chars() {
        match c {
            // The accents, now apart from their letters.
            '\u{300}'..='\u{36f}' => {}
            'ß' => out.push_str("ss"),
            'æ' => out.push_str("ae"),
            'œ' => out.push_str("oe"),
            'þ' => out.push_str("th"),
            'ø' => out.push('o'),
            'đ' | 'ð' => out.push('d'),
            'ł' => out.push('l'),
            'ı' => out.push('i'),
            _ => out.push(c),
        }
    }
    Cow::Owned(out)
}

/// What the user searches for, ready to compare with many texts.
pub(crate) struct Search {
    phrase: String,
    words: Vec<String>,
}

impl Search {
    pub(crate) fn new(text: &str) -> Self {
        let phrase = fold(text.trim()).into_owned();
        let words = phrase
            .split(|c: char| !c.is_alphanumeric())
            .filter(|word| !word.is_empty())
            .map(str::to_string)
            .collect();
        Self { phrase, words }
    }

    /// Whether a program fits: its title has all the words, in any order, or
    /// its description has the text as it is. A description is so long that
    /// it often has the words somewhere.
    pub(crate) fn fits(&self, title: &str, description: Option<&str>) -> bool {
        let title = fold(title);
        title.contains(&self.phrase)
            || !self.words.is_empty() && self.words.iter().all(|word| title.contains(word))
            || description.is_some_and(|text| fold(text).contains(&self.phrase))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fits(text: &str, title: &str) -> bool {
        Search::new(text).fits(title, None)
    }

    #[test]
    fn accents_and_capitals_make_no_difference() {
        assert!(fits("amelie", "Le fabuleux destin d'Amélie"));
        assert!(fits(" ÉTÉ ", "Un ete"));
        assert!(fits("smorrebrod", "Smørrebrød"));
        assert!(fits("strasse", "Lindenstraße"));
        for (letter, plain) in [
            ("Æ", "ae"),
            ("Œ", "oe"),
            ("Þ", "th"),
            ("Đ", "d"),
            ("Ð", "d"),
        ] {
            assert_eq!(fold(letter), plain);
        }
        assert_eq!(fold("Łódź ı"), "lodz i");
        assert_eq!(fold("ABC abc 1"), "abc abc 1");
        assert_eq!(fold("Новости"), "новости");
    }

    #[test]
    fn a_title_needs_all_the_words_in_any_order() {
        assert!(fits("day match", "Match of the Day"));
        assert!(fits("spider man", "Spider-Man"));
        assert!(!fits("match night", "Match of the Day"));
    }

    #[test]
    fn a_description_needs_the_text_as_it_is() {
        let about = Some("The day of the big match.");
        assert!(Search::new("BIG match").fits("Sport", about));
        assert!(!Search::new("match big").fits("Sport", about));
        assert!(!Search::new("match").fits("Sport", None));
    }

    #[test]
    fn signs_alone_are_found_as_they_are() {
        assert!(fits("+", "Canal+ Live"));
        assert!(!fits("+", "Canal Live"));
    }
}
