//! Reads a ledger from stdin and writes its result to stdout. If the ledger has no
//! result, the name of the failure goes to stderr and the exit code is the one in
//! docs/04 section 8.
#![forbid(unsafe_code)]

use azara_core::run;
use std::io::{self, Read, Write};
use std::process::ExitCode;

/// More than the 120 MB that docs/02 allows for a ledger. The limit keeps an endless
/// input from using up the memory of the service.
const MAX_LEDGER_BYTES: usize = 160 * 1024 * 1024;

/// For trouble that says nothing about the ledger, such as a closed pipe. The codes
/// that judge a ledger start at 2.
const EXIT_NO_ANSWER: u8 = 1;

fn read_ledger() -> io::Result<Vec<u8>> {
    let mut ledger = Vec::new();
    let mut input = io::stdin().lock().take(MAX_LEDGER_BYTES as u64 + 1);
    input.read_to_end(&mut ledger)?;
    if ledger.len() > MAX_LEDGER_BYTES {
        return Err(io::Error::other("the ledger is larger than 160 MiB"));
    }
    Ok(ledger)
}

fn write_result(result: &[u8]) -> io::Result<()> {
    let mut output = io::stdout().lock();
    output.write_all(result)?;
    output.flush()
}

fn stop(message: &str, code: u8) -> ExitCode {
    // The exit code says the same, so a closed stderr changes nothing.
    let _ = writeln!(io::stderr(), "{message}");
    ExitCode::from(code)
}

fn main() -> ExitCode {
    let ledger = match read_ledger() {
        Ok(ledger) => ledger,
        Err(error) => return stop(&format!("cannot read the ledger: {error}"), EXIT_NO_ANSWER),
    };
    let result = match run(&ledger) {
        Ok(result) => result,
        Err(failure) => return stop(failure.name(), failure.exit_code()),
    };
    match write_result(&result) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => stop(&format!("cannot write the result: {error}"), EXIT_NO_ANSWER),
    }
}
