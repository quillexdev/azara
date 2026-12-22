//! Reads the `azara-ledger,1` format of docs/04 section 5. Every check runs in the
//! order of the reference engine in section 9, because a ledger with several
//! mistakes has to stop both engines at the same one.

use crate::Failure;
use crate::u256::U256;

pub type Address = [u8; 20];

pub const ZERO_ADDRESS: Address = [0; 20];

/// A transfer has the most fields of all lines: its kind and four values.
const MAX_FIELDS: usize = 5;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    HoldersTwab,
    FixedSplit,
}

/// The part of the header that the calculation uses.
#[derive(Debug)]
pub struct Header {
    pub chain_id: U256,
    pub distributor: Address,
    pub epoch_id: U256,
    pub mode: Mode,
    pub start_block: U256,
    pub end_block: U256,
    pub pool: U256,
    pub min_amount: U256,
}

/// A line of the body.
#[derive(Debug, PartialEq, Eq)]
pub enum Row {
    /// `x`, an account that receives nothing.
    Excluded { account: Address },
    /// `o`, a balance from before the window.
    Opening { account: Address, balance: U256 },
    /// `t`, a transfer inside the window.
    Transfer {
        block: U256,
        from: Address,
        to: Address,
        amount: U256,
    },
    /// `w`, a share in a fixed split.
    Share { account: Address, share: U256 },
}

/// The first field of a body line. The first three have to come in this order.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Kind {
    Excluded,
    Opening,
    Transfer,
    Share,
}

struct Line<'a> {
    /// Fields beyond the last one that any line may have are counted, not kept.
    fields: [&'a [u8]; MAX_FIELDS],
    count: usize,
}

#[derive(Clone, Copy)]
struct Lines<'a> {
    bytes: &'a [u8],
    position: usize,
}

impl<'a> Lines<'a> {
    /// The next line split at its commas, or `None` at the end of the file.
    fn next_line(&mut self) -> Option<Line<'a>> {
        if self.is_finished() {
            return None;
        }
        let bytes = self.bytes;
        let mut line = Line {
            fields: [&[]; MAX_FIELDS],
            count: 0,
        };
        let mut start = self.position;
        let mut at = start;
        while at < bytes.len() {
            let byte = bytes[at];
            if byte == b',' || byte == b'\n' {
                if line.count < MAX_FIELDS {
                    line.fields[line.count] = &bytes[start..at];
                }
                line.count += 1;
                start = at + 1;
            }
            at += 1;
            if byte == b'\n' {
                break;
            }
        }
        self.position = at;
        Some(line)
    }

    /// A header line with this name and this many values.
    fn take(&mut self, name: &[u8], values: usize) -> Result<Line<'a>, Failure> {
        let line = self.next_line().ok_or(Failure::BadHeader)?;
        if line.fields[0] != name || line.count != 1 + values {
            return Err(Failure::BadHeader);
        }
        Ok(line)
    }

    fn is_finished(&self) -> bool {
        self.position >= self.bytes.len()
    }
}

/// A ledger whose encoding and header are correct. Its body is checked while the
/// rows are read, so that mistakes in it show up in the order of the file.
pub struct Ledger<'a> {
    pub header: Header,
    body: Lines<'a>,
}

impl<'a> Ledger<'a> {
    pub fn open(bytes: &'a [u8]) -> Result<Ledger<'a>, Failure> {
        check_encoding(bytes)?;
        let mut lines = Lines { bytes, position: 0 };
        let header = read_header(&mut lines)?;
        Ok(Ledger {
            header,
            body: lines,
        })
    }

    /// Starts at the first row, however often it is called.
    pub fn rows(&self) -> Rows<'a> {
        Rows {
            lines: self.body,
            mode: self.header.mode,
            end_block: self.header.end_block,
            stage: Kind::Excluded,
            last_account: None,
            last_block: self.header.start_block,
            count: 0,
        }
    }
}

pub struct Rows<'a> {
    lines: Lines<'a>,
    mode: Mode,
    end_block: U256,
    stage: Kind,
    /// The account of the line before, if that line is of the same kind.
    last_account: Option<Address>,
    last_block: U256,
    count: u64,
}

impl Rows<'_> {
    /// The next row, or `None` once a correct `end` line has closed the file.
    pub fn next_row(&mut self) -> Result<Option<Row>, Failure> {
        let line = self.lines.next_line().ok_or(Failure::BadHeader)?;
        if line.fields[0] == b"end" {
            self.check_end(&line)?;
            return Ok(None);
        }
        let row = self.read_row(&line)?;
        self.count += 1;
        Ok(Some(row))
    }

    /// The reference engine reads this line like one of the header. That is why a
    /// missing `end` line and one with too many values are `BAD_HEADER`.
    fn check_end(&self, line: &Line) -> Result<(), Failure> {
        if line.count != 2 {
            return Err(Failure::BadHeader);
        }
        if read_number(line.fields[1])? != U256::from(self.count) || !self.lines.is_finished() {
            return Err(Failure::BadEnd);
        }
        Ok(())
    }

    fn read_row(&mut self, line: &Line) -> Result<Row, Failure> {
        let kind = match (self.mode, line.fields[0]) {
            (Mode::HoldersTwab, b"x") => Kind::Excluded,
            (Mode::HoldersTwab, b"o") => Kind::Opening,
            (Mode::HoldersTwab, b"t") => Kind::Transfer,
            (Mode::FixedSplit, b"w") => Kind::Share,
            _ => return Err(Failure::BadOrder),
        };
        if kind < self.stage {
            return Err(Failure::BadOrder);
        }
        if kind > self.stage {
            self.stage = kind;
            self.last_account = None;
        }
        match kind {
            Kind::Excluded => {
                let account = self.read_account(line, 1)?;
                Ok(Row::Excluded { account })
            }
            Kind::Opening => {
                let (account, balance) = self.read_entry(line)?;
                Ok(Row::Opening { account, balance })
            }
            Kind::Transfer => self.read_transfer(line),
            Kind::Share => {
                let (account, share) = self.read_entry(line)?;
                Ok(Row::Share { account, share })
            }
        }
    }

    /// The first value of a line whose accounts have to rise.
    fn read_account(&mut self, line: &Line, values: usize) -> Result<Address, Failure> {
        if line.count != 1 + values {
            return Err(Failure::BadLine);
        }
        let account = read_address(line.fields[1])?;
        // `None` is below every account, so the first line of a kind passes.
        if Some(account) <= self.last_account {
            return Err(Failure::BadOrder);
        }
        self.last_account = Some(account);
        Ok(account)
    }

    /// An account with the balance or the share that it holds.
    fn read_entry(&mut self, line: &Line) -> Result<(Address, U256), Failure> {
        let account = self.read_account(line, 2)?;
        let value = read_number(line.fields[2])?;
        if value.is_zero() || account == ZERO_ADDRESS {
            return Err(Failure::BadLine);
        }
        Ok((account, value))
    }

    fn read_transfer(&mut self, line: &Line) -> Result<Row, Failure> {
        if line.count != 5 {
            return Err(Failure::BadLine);
        }
        let block = read_number(line.fields[1])?;
        let from = read_address(line.fields[2])?;
        let to = read_address(line.fields[3])?;
        let amount = read_number(line.fields[4])?;
        if block.is_below(self.last_block) || !block.is_below(self.end_block) {
            return Err(Failure::BadOrder);
        }
        if amount.is_zero() || from == to {
            return Err(Failure::BadLine);
        }
        self.last_block = block;
        Ok(Row::Transfer {
            block,
            from,
            to,
            amount,
        })
    }
}

/// Printable ASCII and newlines, with a newline at the very end.
fn check_encoding(bytes: &[u8]) -> Result<(), Failure> {
    if bytes.last() != Some(&b'\n') {
        return Err(Failure::BadEncoding);
    }
    for &byte in bytes {
        if byte != b'\n' && !(b' '..=b'~').contains(&byte) {
            return Err(Failure::BadEncoding);
        }
    }
    Ok(())
}

fn read_header(lines: &mut Lines) -> Result<Header, Failure> {
    if lines.take(b"azara-ledger", 1)?.fields[1] != b"1" {
        return Err(Failure::BadVersion);
    }
    let chain_id = read_number(lines.take(b"chain", 1)?.fields[1])?;
    let distributor = read_address(lines.take(b"distributor", 1)?.fields[1])?;
    let epoch_id = read_number(lines.take(b"epoch", 1)?.fields[1])?;
    // The policy hash and the token do not change the result, but they have to be
    // well formed. The attester compares them with the chain.
    read_hex::<32>(lines.take(b"policy", 1)?.fields[1]).ok_or(Failure::BadHash)?;
    let mode = match lines.take(b"mode", 1)?.fields[1] {
        b"holders-twab" => Mode::HoldersTwab,
        b"fixed-split" => Mode::FixedSplit,
        _ => return Err(Failure::BadMode),
    };
    if mode == Mode::HoldersTwab {
        read_address(lines.take(b"token", 1)?.fields[1])?;
    }
    let period = lines.take(b"period", 2)?;
    let period_start = read_number(period.fields[1])?;
    let period_end = read_number(period.fields[2])?;
    let window = lines.take(b"window", 2)?;
    let start_block = read_number(window.fields[1])?;
    let end_block = read_number(window.fields[2])?;
    if !period_start.is_below(period_end) || !start_block.is_below(end_block) {
        return Err(Failure::BadWindow);
    }
    let pool = read_number(lines.take(b"pool", 1)?.fields[1])?;
    let min_amount = read_number(lines.take(b"min", 1)?.fields[1])?;
    if pool.is_zero() {
        return Err(Failure::ZeroPool);
    }
    Ok(Header {
        chain_id,
        distributor,
        epoch_id,
        mode,
        start_block,
        end_block,
        pool,
        min_amount,
    })
}

fn read_number(text: &[u8]) -> Result<U256, Failure> {
    U256::from_decimal(text).ok_or(Failure::BadNumber)
}

fn read_address(text: &[u8]) -> Result<Address, Failure> {
    read_hex(text).ok_or(Failure::BadAddress)
}

/// Reads `0x` followed by exactly N bytes in lowercase.
fn read_hex<const N: usize>(text: &[u8]) -> Option<[u8; N]> {
    if text.len() != 2 + 2 * N || text[0] != b'0' || text[1] != b'x' {
        return None;
    }
    let mut bytes = [0; N];
    for i in 0..N {
        let high = hex_digit(text[2 + 2 * i])?;
        let low = hex_digit(text[3 + 2 * i])?;
        bytes[i] = 16 * high + low;
    }
    Some(bytes)
}

fn hex_digit(character: u8) -> Option<u8> {
    match character {
        b'0'..=b'9' => Some(character - b'0'),
        b'a'..=b'f' => Some(character - b'a' + 10),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::{Ledger, Row, read_address};
    use crate::Failure;
    use crate::u256::U256;

    const HOLDERS: &str = "azara-ledger,1\nchain,1\n\
        distributor,0x00000000000000000000000000000000000d1577\nepoch,1\n\
        policy,0x1111111111111111111111111111111111111111111111111111111111111111\n\
        mode,holders-twab\ntoken,0x00000000000000000000000000000000000070c0\n\
        period,1,2\nwindow,10,20\npool,5\nmin,0\n";

    fn account(last: u8) -> [u8; 20] {
        let mut address = [0; 20];
        address[19] = last;
        address
    }

    /// The rows up to the end of the file or up to the first mistake.
    fn read(body: &str) -> (Vec<Row>, Result<(), Failure>) {
        let text = format!("{HOLDERS}{body}");
        let ledger = Ledger::open(text.as_bytes()).expect("the header is correct");
        let mut rows = ledger.rows();
        let mut found = Vec::new();
        loop {
            match rows.next_row() {
                Ok(Some(row)) => found.push(row),
                Ok(None) => return (found, Ok(())),
                Err(failure) => return (found, Err(failure)),
            }
        }
    }

    #[test]
    fn reads_every_kind_of_row() {
        let a = "0x0000000000000000000000000000000000000001";
        let b = "0x0000000000000000000000000000000000000002";
        let (rows, end) = read(&format!("x,{b}\no,{a},7\nt,10,{a},{b},3\nend,3\n"));
        assert_eq!(end, Ok(()));
        assert_eq!(
            rows,
            [
                Row::Excluded {
                    account: account(2)
                },
                Row::Opening {
                    account: account(1),
                    balance: U256::from(7)
                },
                Row::Transfer {
                    block: U256::from(10),
                    from: account(1),
                    to: account(2),
                    amount: U256::from(3)
                },
            ]
        );
    }

    #[test]
    fn keeps_the_rows_before_a_mistake() {
        let a = "0x0000000000000000000000000000000000000001";
        let (rows, end) = read(&format!("o,{a},7\no,{a},7\nend,2\n"));
        assert_eq!(rows.len(), 1);
        assert_eq!(end, Err(Failure::BadOrder));
    }

    #[test]
    fn reads_the_rows_again_from_the_start() {
        let text = format!("{HOLDERS}x,0x0000000000000000000000000000000000000001\nend,1\n");
        let ledger = Ledger::open(text.as_bytes()).expect("the header is correct");
        for _ in 0..2 {
            let mut rows = ledger.rows();
            assert!(matches!(rows.next_row(), Ok(Some(Row::Excluded { .. }))));
            assert_eq!(rows.next_row(), Ok(None));
        }
    }

    #[test]
    fn reads_only_lowercase_addresses_of_the_right_length() {
        let mut expected = [0xff; 20];
        expected[0] = 0x0a;
        assert_eq!(
            read_address(b"0x0affffffffffffffffffffffffffffffffffffff"),
            Ok(expected)
        );
        let wrong: [&[u8]; 7] = [
            b"",
            b"0x",
            b"0X0affffffffffffffffffffffffffffffffffffff",
            b"0x0Affffffffffffffffffffffffffffffffffffff",
            b"0x0afffffffffffffffffffffffffffffffffffff",
            b"0x0affffffffffffffffffffffffffffffffffffff0",
            b"0x0affffffffffffffffffffffffffffffffffffg0",
        ];
        for text in wrong {
            assert_eq!(read_address(text), Err(Failure::BadAddress));
        }
    }
}
