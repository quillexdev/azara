//! Runs the vectors in engine/vectors, which every engine shares, through the
//! library and through the program itself.

use azara_core::keccak::keccak256;
use azara_core::merkle::{encode_leaf, hash_leaf, hash_pair};
use azara_core::run;
use azara_core::u256::U256;
use std::collections::BTreeSet;
use std::fs;
use std::io::Write;
use std::path::Path;
use std::process::{Command, Output, Stdio};

const VECTORS: [&str; 5] = ["V1", "V2", "V3", "V4", "V5"];

/// The table in docs/04 section 8.
const EXIT_CODES: [(&str, i32); 15] = [
    ("BAD_ENCODING", 2),
    ("BAD_HEADER", 2),
    ("BAD_VERSION", 2),
    ("BAD_MODE", 2),
    ("BAD_WINDOW", 2),
    ("BAD_NUMBER", 2),
    ("BAD_ADDRESS", 2),
    ("BAD_HASH", 2),
    ("BAD_LINE", 2),
    ("BAD_ORDER", 2),
    ("BAD_END", 2),
    ("ZERO_POOL", 2),
    ("NEGATIVE_BALANCE", 3),
    ("OVERFLOW", 3),
    ("NO_RECIPIENTS", 4),
];

const MAX_LEDGER_BYTES: usize = 160 * 1024 * 1024;

fn read_file(name: &str) -> Vec<u8> {
    let folder = Path::new(env!("CARGO_MANIFEST_DIR")).join("../vectors");
    fs::read(folder.join(name)).expect(name)
}

fn read_text(name: &str) -> String {
    String::from_utf8(read_file(name)).expect(name)
}

fn run_program(ledger: &[u8]) -> Output {
    let mut program = Command::new(env!("CARGO_BIN_EXE_azara_engine"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("the program starts");
    // The program reads all of its input before it answers. The pipe closes at the
    // end of this statement, which ends the ledger.
    program
        .stdin
        .take()
        .expect("stdin is a pipe")
        .write_all(ledger)
        .expect("the program reads the ledger");
    program.wait_with_output().expect("the program ends")
}

/// Every string of a JSON file in the order of the file, keys included. The vectors
/// hold nothing but strings, so this is all that has to be read.
fn json_strings(json: &str) -> Vec<String> {
    let mut strings = Vec::new();
    let mut characters = json.chars();
    while let Some(character) = characters.next() {
        if character != '"' {
            continue;
        }
        let mut text = String::new();
        loop {
            let character = characters.next().expect("a string has an end");
            if character == '"' {
                break;
            }
            if character != '\\' {
                text.push(character);
                continue;
            }
            text.push(match characters.next().expect("an escape has an end") {
                'b' => '\u{8}',
                'f' => '\u{c}',
                'n' => '\n',
                'r' => '\r',
                't' => '\t',
                'u' => {
                    let mut code = 0;
                    for _ in 0..4 {
                        let digit = characters.next().and_then(|digit| digit.to_digit(16));
                        code = 16 * code + digit.expect("an escape has four digits");
                    }
                    char::from_u32(code).expect("the vectors use no surrogates")
                }
                same => same,
            });
        }
        strings.push(text);
    }
    strings
}

fn hex(bytes: &[u8]) -> String {
    let mut text = String::from("0x");
    for byte in bytes {
        text += &format!("{byte:02x}");
    }
    text
}

fn from_hex<const N: usize>(text: &str) -> [u8; N] {
    let digits = text.strip_prefix("0x").expect("hex starts with 0x");
    assert_eq!(digits.len(), 2 * N, "{text}");
    let mut bytes = [0; N];
    for (i, byte) in bytes.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&digits[2 * i..2 * i + 2], 16).expect(text);
    }
    bytes
}

/// The values of the first line of this kind, for example of `pool,5`.
fn values_of<'a>(file: &'a str, kind: &str) -> Vec<&'a str> {
    for line in file.lines() {
        let mut fields = line.split(',');
        if fields.next() == Some(kind) {
            return fields.collect();
        }
    }
    panic!("there is no line {kind}");
}

fn number(text: &str) -> U256 {
    U256::from_decimal(text.as_bytes()).expect(text)
}

#[test]
fn canonical_ledgers_give_the_canonical_bytes() {
    for name in VECTORS {
        let ledger = read_file(&format!("{name}.ledger"));
        let expected = read_file(&format!("{name}.result"));
        assert_eq!(run(&ledger).as_ref(), Ok(&expected), "{name}");

        let output = run_program(&ledger);
        assert_eq!(output.status.code(), Some(0), "{name}");
        assert_eq!(output.stdout, expected, "{name}");
        assert!(output.stderr.is_empty(), "{name}");
    }
}

#[test]
fn broken_ledgers_stop_with_the_right_failure() {
    let strings = json_strings(&read_text("errors.json"));
    let mut seen = BTreeSet::new();
    for case in strings.chunks(6) {
        let [name_key, name, code_key, code, ledger_key, ledger] = case else {
            panic!("a case has three strings with a key each: {case:?}");
        };
        assert_eq!([name_key, code_key, ledger_key], ["name", "code", "ledger"]);
        let exit_code = EXIT_CODES
            .iter()
            .find(|(known, _)| known == code)
            .map(|(_, exit_code)| *exit_code);

        let failure = run(ledger.as_bytes()).expect_err(name);
        assert_eq!(failure.name(), code, "{name}");
        assert_eq!(Some(i32::from(failure.exit_code())), exit_code, "{name}");

        let output = run_program(ledger.as_bytes());
        assert_eq!(output.status.code(), exit_code, "{name}");
        assert_eq!(output.stderr, format!("{code}\n").as_bytes(), "{name}");
        assert!(output.stdout.is_empty(), "{name}");
        seen.insert(code.as_str());
    }
    for (code, _) in EXIT_CODES {
        assert!(seen.contains(code), "no vector stops with {code}");
    }
}

#[test]
fn canonical_texts_have_the_canonical_hashes() {
    let strings = json_strings(&read_text("canonical.json"));
    let mut checked = 0;
    for (i, key) in strings.iter().enumerate() {
        if key == "text" {
            assert_eq!(strings[i + 2], "hash");
            assert_eq!(hex(&keccak256(strings[i + 1].as_bytes())), strings[i + 3]);
            checked += 1;
        }
    }
    assert_eq!(checked, 7);
}

/// The first leaf of every vector, its canonical proof and the root in the result
/// belong together.
#[test]
fn canonical_proofs_lead_to_the_computed_root() {
    let strings = json_strings(&read_text("canonical.json"));
    for name in VECTORS {
        let ledger = read_text(&format!("{name}.ledger"));
        let result = run(ledger.as_bytes()).expect(name);
        let result = String::from_utf8(result).expect("a result is text");
        let first = values_of(&result, "a");
        let leaf = encode_leaf(
            number(values_of(&ledger, "chain")[0]),
            &from_hex(values_of(&ledger, "distributor")[0]),
            number(values_of(&ledger, "epoch")[0]),
            &from_hex(first[0]),
            number(first[2]),
        );
        if name == "V1" {
            let key = strings.iter().position(|text| text == "encodedLeaf");
            assert_eq!(hex(&leaf), strings[key.expect("the leaf is there") + 1]);
        }

        let key = strings.iter().position(|text| text == name);
        let mut hash = hash_leaf(&leaf);
        for sibling in &strings[key.expect("the proof is there") + 1..] {
            if !sibling.starts_with("0x") {
                break;
            }
            hash = hash_pair(&hash, &from_hex(sibling));
        }
        assert_eq!(hex(&hash), values_of(&result, "root")[0], "{name}");
    }
}

/// A file above the limit gets no verdict, because nothing is known about it.
#[test]
fn refuses_files_above_the_limit() {
    let mut ledger = vec![0; MAX_LEDGER_BYTES];
    let output = run_program(&ledger);
    assert_eq!(output.status.code(), Some(2));
    assert_eq!(output.stderr, b"BAD_ENCODING\n");

    ledger.push(0);
    let output = run_program(&ledger);
    assert_eq!(output.status.code(), Some(1));
    assert!(output.stdout.is_empty());
    let message = String::from_utf8(output.stderr).expect("the message is text");
    assert!(message.contains("larger than 160 MiB"), "{message}");
}
