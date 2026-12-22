//! The second engine of Azara. It turns an `azara-ledger,1` file into an
//! `azara-result,1` file, as docs/04 defines both. It reads no clock, file, network
//! or random number, so a ledger always gives the same bytes.
//!
//! The source is plain on purpose: loops, arrays, structs and `Vec`. Rattle has to
//! be able to compile the same files later (docs/05 section 6).
#![forbid(unsafe_code)]
// Every input has to end in a result or in one of the failures below.
#![cfg_attr(
    not(test),
    deny(
        clippy::expect_used,
        clippy::panic,
        clippy::unreachable,
        clippy::unwrap_used
    )
)]

pub mod alloc;
pub mod keccak;
pub mod merkle;
pub mod parse;
#[cfg(test)]
mod testing;
pub mod twab;
pub mod u256;

use crate::alloc::{Payout, allocate, sum_amounts, sum_weights};
use crate::keccak::{Hash, keccak256};
use crate::merkle::{build_tree, encode_leaf, hash_leaf};
use crate::parse::Ledger;
use crate::twab::weigh;
use crate::u256::U256;

/// Why a ledger has no result. The names and the exit codes are those of docs/04
/// section 8, and the first engine uses the same ones.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Failure {
    BadEncoding,
    BadHeader,
    BadVersion,
    BadMode,
    BadWindow,
    BadNumber,
    BadAddress,
    BadHash,
    BadLine,
    BadOrder,
    BadEnd,
    ZeroPool,
    NegativeBalance,
    Overflow,
    NoRecipients,
}

impl Failure {
    pub fn name(self) -> &'static str {
        match self {
            Failure::BadEncoding => "BAD_ENCODING",
            Failure::BadHeader => "BAD_HEADER",
            Failure::BadVersion => "BAD_VERSION",
            Failure::BadMode => "BAD_MODE",
            Failure::BadWindow => "BAD_WINDOW",
            Failure::BadNumber => "BAD_NUMBER",
            Failure::BadAddress => "BAD_ADDRESS",
            Failure::BadHash => "BAD_HASH",
            Failure::BadLine => "BAD_LINE",
            Failure::BadOrder => "BAD_ORDER",
            Failure::BadEnd => "BAD_END",
            Failure::ZeroPool => "ZERO_POOL",
            Failure::NegativeBalance => "NEGATIVE_BALANCE",
            Failure::Overflow => "OVERFLOW",
            Failure::NoRecipients => "NO_RECIPIENTS",
        }
    }

    pub fn exit_code(self) -> u8 {
        match self {
            Failure::BadEncoding
            | Failure::BadHeader
            | Failure::BadVersion
            | Failure::BadMode
            | Failure::BadWindow
            | Failure::BadNumber
            | Failure::BadAddress
            | Failure::BadHash
            | Failure::BadLine
            | Failure::BadOrder
            | Failure::BadEnd
            | Failure::ZeroPool => 2,
            Failure::NegativeBalance | Failure::Overflow => 3,
            Failure::NoRecipients => 4,
        }
    }
}

/// Computes the result of a ledger.
pub fn run(bytes: &[u8]) -> Result<Vec<u8>, Failure> {
    let ledger = Ledger::open(bytes)?;
    let header = &ledger.header;
    let weights = weigh(&ledger)?;
    let whole = sum_weights(&weights)?;
    let payouts = allocate(header.pool, header.min_amount, &weights, whole)?;
    let total = sum_amounts(&payouts)?;
    // Every amount is rounded down, so together they never exceed the pool. If they
    // ever did, it would be better to have no result than to sign this one.
    let dust = header.pool.checked_sub(total).ok_or(Failure::Overflow)?;

    let mut leaves = Vec::with_capacity(payouts.len());
    for payout in &payouts {
        leaves.push(hash_leaf(&encode_leaf(
            header.chain_id,
            &header.distributor,
            header.epoch_id,
            &payout.account,
            payout.amount,
        )));
    }
    let nodes = build_tree(leaves);
    // There is no root when nobody has any weight or every amount is too small.
    let root = nodes.last().ok_or(Failure::NoRecipients)?;

    let data_hash = keccak256(bytes);
    Ok(write_result(&data_hash, root, whole, total, dust, &payouts))
}

/// The `azara-result,1` format of docs/04 section 6.
fn write_result(
    data_hash: &Hash,
    root: &Hash,
    whole: U256,
    total: U256,
    dust: U256,
    payouts: &[Payout],
) -> Vec<u8> {
    let count = U256::from(payouts.len() as u64);
    let mut text = Vec::new();
    text.extend_from_slice(b"azara-result,1\nledger,");
    write_hex(&mut text, data_hash);
    text.extend_from_slice(b"\nroot,");
    write_hex(&mut text, root);
    text.extend_from_slice(b"\nweight,");
    whole.write_decimal(&mut text);
    text.extend_from_slice(b"\ntotal,");
    total.write_decimal(&mut text);
    text.extend_from_slice(b"\ndust,");
    dust.write_decimal(&mut text);
    text.extend_from_slice(b"\ncount,");
    count.write_decimal(&mut text);
    for payout in payouts {
        text.extend_from_slice(b"\na,");
        write_hex(&mut text, &payout.account);
        text.push(b',');
        payout.weight.write_decimal(&mut text);
        text.push(b',');
        payout.amount.write_decimal(&mut text);
    }
    text.extend_from_slice(b"\nend,");
    count.write_decimal(&mut text);
    text.push(b'\n');
    text
}

fn write_hex(text: &mut Vec<u8>, bytes: &[u8]) {
    let digits = b"0123456789abcdef";
    text.extend_from_slice(b"0x");
    for &byte in bytes {
        text.push(digits[usize::from(byte / 16)]);
        text.push(digits[usize::from(byte % 16)]);
    }
}

#[cfg(test)]
mod tests {
    use super::run;
    use crate::testing::Random;
    use std::collections::BTreeSet;

    const FIXED: &str = include_str!("../../vectors/V1.ledger");
    const HOLDERS: &str = include_str!("../../vectors/V2.ledger");

    const ACCOUNTS: [&str; 6] = [
        "0x0000000000000000000000000000000000000000",
        "0x00000000000000000000000000000000000d1577",
        "0x1111111111111111111111111111111111111111",
        "0x2222222222222222222222222222222222222222",
        "0x9999999999999999999999999999999999999999",
        "0x111111111111111111111111111111111111111",
    ];

    const NUMBERS: [&str; 12] = [
        "0",
        "1",
        "2",
        "1000",
        "1500",
        "1999",
        "2000",
        "340282366920938463463374607431768211456",
        "57896044618658097711785492504343953926634992332820282019728792003956564819968",
        "115792089237316195423570985008687907853269984665640564039457584007913129639935",
        "115792089237316195423570985008687907853269984665640564039457584007913129639936",
        "01",
    ];

    fn any_bytes(random: &mut Random) -> Vec<u8> {
        let mut bytes = Vec::new();
        for _ in 0..random.below(200) {
            bytes.push(random.bits() as u8);
        }
        bytes
    }

    /// Lines made of the characters that a ledger uses.
    fn any_text(random: &mut Random) -> Vec<u8> {
        let characters = b"0123456789abcdefx,,,\n\n\notwend-";
        let mut text = Vec::new();
        for _ in 0..random.below(300) {
            text.push(characters[random.below(characters.len() as u64) as usize]);
        }
        text.push(b'\n');
        text
    }

    /// Some bytes of a correct ledger replaced, removed or repeated.
    fn damaged_ledger(random: &mut Random) -> Vec<u8> {
        let mut bytes = random.pick(&[FIXED, HOLDERS]).as_bytes().to_vec();
        for _ in 0..1 + random.below(4) {
            let at = random.below(bytes.len() as u64) as usize;
            match random.below(4) {
                0 => bytes[at] = random.bits() as u8,
                1 => bytes[at] = b'0' + random.below(10) as u8,
                2 => {
                    bytes.remove(at);
                }
                _ => bytes.insert(at, bytes[at]),
            }
        }
        bytes
    }

    /// A correct start, and then a pool, a minimum and rows with values at the limits.
    fn extreme_rows(random: &mut Random) -> Vec<u8> {
        let (ledger, kinds) = if random.below(3) == 0 {
            (FIXED, ["w", "w", "w"])
        } else {
            (HOLDERS, ["x", "o", "t"])
        };
        let start = ledger.find("pool,").expect("every ledger has a pool");
        let mut text = format!(
            "{}pool,{}\nmin,{}\n",
            &ledger[..start],
            random.pick(&NUMBERS),
            random.pick(&NUMBERS)
        );
        let mut rows = 0;
        for kind in kinds {
            for _ in 0..random.below(4) {
                let account = random.pick(&ACCOUNTS);
                text += &match kind {
                    "x" => format!("x,{account}\n"),
                    "t" => format!(
                        "t,{},{account},{},{}\n",
                        random.pick(&NUMBERS[3..7]),
                        random.pick(&ACCOUNTS),
                        random.pick(&NUMBERS)
                    ),
                    _ => format!("{kind},{account},{}\n", random.pick(&NUMBERS)),
                };
                rows += 1;
            }
        }
        if random.below(8) == 0 {
            rows += 1;
        }
        text += &format!("end,{rows}\n");
        text.into_bytes()
    }

    /// The program stops with an answer for every input, and with the same one each
    /// time (property P6 of docs/04). A panic anywhere fails this test.
    #[test]
    fn every_input_has_an_answer_and_always_the_same_one() {
        let mut random = Random::new(5);
        let mut answers = BTreeSet::new();
        for round in 0..200_000 {
            let bytes = match round % 4 {
                0 => any_bytes(&mut random),
                1 => any_text(&mut random),
                2 => damaged_ledger(&mut random),
                _ => extreme_rows(&mut random),
            };
            let answer = run(&bytes);
            assert_eq!(answer, run(&bytes));
            answers.insert(match answer {
                Ok(_) => "a result",
                Err(failure) => failure.name(),
            });
        }
        // The inputs are only worth something if they get past every check.
        let reached: Vec<&str> = answers.into_iter().collect();
        assert_eq!(
            reached,
            [
                "BAD_ADDRESS",
                "BAD_ENCODING",
                "BAD_END",
                "BAD_HASH",
                "BAD_HEADER",
                "BAD_LINE",
                "BAD_MODE",
                "BAD_NUMBER",
                "BAD_ORDER",
                "BAD_VERSION",
                "BAD_WINDOW",
                "NEGATIVE_BALANCE",
                "NO_RECIPIENTS",
                "OVERFLOW",
                "ZERO_POOL",
                "a result",
            ]
        );
    }
}
