//! Keccak-256 as Ethereum uses it. Its padding differs from that of SHA3-256.

pub type Hash = [u8; 32];

/// The state has 200 bytes. Twice the size of the hash is held back, and the rest
/// takes in the message block by block.
const BLOCK: usize = 136;

const ROUND_CONSTANTS: [u64; 24] = [
    0x0000000000000001,
    0x0000000000008082,
    0x800000000000808a,
    0x8000000080008000,
    0x000000000000808b,
    0x0000000080000001,
    0x8000000080008081,
    0x8000000000008009,
    0x000000000000008a,
    0x0000000000000088,
    0x0000000080008009,
    0x000000008000000a,
    0x000000008000808b,
    0x800000000000008b,
    0x8000000000008089,
    0x8000000000008003,
    0x8000000000008002,
    0x8000000000000080,
    0x000000000000800a,
    0x800000008000000a,
    0x8000000080008081,
    0x8000000000008080,
    0x0000000080000001,
    0x8000000080008008,
];

/// How far each lane is turned, by row and then by column.
const ROTATIONS: [[u32; 5]; 5] = [
    [0, 1, 62, 28, 27],
    [36, 44, 6, 55, 20],
    [3, 10, 43, 25, 39],
    [41, 45, 15, 21, 8],
    [18, 2, 61, 56, 14],
];

/// Keccak-f[1600]. The lane in column x and row y is at x + 5 * y.
fn permute(state: &mut [u64; 25]) {
    for constant in ROUND_CONSTANTS {
        // Theta
        let mut parity = [0; 5];
        for x in 0..5 {
            parity[x] = state[x] ^ state[x + 5] ^ state[x + 10] ^ state[x + 15] ^ state[x + 20];
        }
        for x in 0..5 {
            let change = parity[(x + 4) % 5] ^ parity[(x + 1) % 5].rotate_left(1);
            for y in 0..5 {
                state[x + 5 * y] ^= change;
            }
        }
        // Rho and pi
        let mut moved = [0; 25];
        for y in 0..5 {
            for x in 0..5 {
                let target = y + 5 * ((2 * x + 3 * y) % 5);
                moved[target] = state[x + 5 * y].rotate_left(ROTATIONS[y][x]);
            }
        }
        // Chi
        for y in 0..5 {
            for x in 0..5 {
                let next = moved[(x + 1) % 5 + 5 * y];
                let after = moved[(x + 2) % 5 + 5 * y];
                state[x + 5 * y] = moved[x + 5 * y] ^ (!next & after);
            }
        }
        // Iota
        state[0] ^= constant;
    }
}

fn absorb(state: &mut [u64; 25], block: &[u8; BLOCK]) {
    for lane in 0..BLOCK / 8 {
        let mut word = 0;
        for i in 0..8 {
            word |= u64::from(block[8 * lane + i]) << (8 * i);
        }
        state[lane] ^= word;
    }
    permute(state);
}

pub fn keccak256(message: &[u8]) -> Hash {
    let mut state = [0; 25];
    let mut block = [0; BLOCK];
    let mut filled = 0;
    for &byte in message {
        block[filled] = byte;
        filled += 1;
        if filled == BLOCK {
            absorb(&mut state, &block);
            block = [0; BLOCK];
            filled = 0;
        }
    }
    // The last block always has room for the padding, because a full one has just
    // been absorbed. Both marks can fall on the same byte.
    block[filled] ^= 0x01;
    block[BLOCK - 1] ^= 0x80;
    absorb(&mut state, &block);

    let mut hash = [0; 32];
    for i in 0..32 {
        hash[i] = (state[i / 8] >> (8 * (i % 8))) as u8;
    }
    hash
}

#[cfg(test)]
mod tests {
    use super::keccak256;
    use std::fmt::Write;

    /// Lengths around the ends of the first and the second block. The hashes come
    /// from OpenSSL and @noble/hashes, which agree on all of them.
    #[test]
    fn hashes_messages_around_the_block_size() {
        let known = [
            (
                0,
                "c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470",
            ),
            (
                1,
                "3ac225168df54212a25c1c01fd35bebfea408fdac2e31ddd6f80a4bbf9a5f1cb",
            ),
            (
                135,
                "34367dc248bbd832f4e3e69dfaac2f92638bd0bbd18f2912ba4ef454919cf446",
            ),
            (
                136,
                "a6c4d403279fe3e0af03729caada8374b5ca54d8065329a3ebcaeb4b60aa386e",
            ),
            (
                137,
                "d869f639c7046b4929fc92a4d988a8b22c55fbadb802c0c66ebcd484f1915f39",
            ),
            (
                271,
                "132f47effd6c8b1b299efa53fe68aece77ec8ae4eb2e294f668eec94f76001e1",
            ),
            (
                272,
                "cf7fcd4f705ee749930d19ca84561a9bf62516bd90a471545fa2f49fdc7e63c8",
            ),
            (
                273,
                "5a7b8187d2778e614097fac3097573de1fee4d972304d3360796a857029bb176",
            ),
        ];
        for (length, expected) in known {
            let mut hash = String::new();
            for byte in keccak256(&vec![b'a'; length]) {
                write!(hash, "{byte:02x}").expect("a string never fails");
            }
            assert_eq!(hash, expected, "{length} bytes");
        }
    }
}
