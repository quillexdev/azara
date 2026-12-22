//! Random numbers for the tests. The same seed always gives the same ones.

use crate::u256::U256;

/// SplitMix64
pub struct Random {
    state: u64,
}

impl Random {
    pub fn new(seed: u64) -> Random {
        Random { state: seed }
    }

    pub fn bits(&mut self) -> u64 {
        self.state = self.state.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut mixed = self.state;
        mixed = (mixed ^ (mixed >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        mixed = (mixed ^ (mixed >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        mixed ^ (mixed >> 31)
    }

    pub fn below(&mut self, limit: u64) -> u64 {
        self.bits() % limit
    }

    pub fn pick<'a, T: ?Sized>(&mut self, items: &[&'a T]) -> &'a T {
        items[self.below(items.len() as u64) as usize]
    }

    /// Short and long numbers are equally likely, and so are numbers close to a
    /// power of two, where carries go wrong first.
    pub fn number(&mut self) -> U256 {
        let base = U256::from(1u64 << 32);
        let mut number = U256::ZERO;
        for _ in 0..self.below(9) {
            let limb = match self.below(4) {
                0 => 0,
                1 => u64::from(u32::MAX),
                _ => self.bits() >> 32,
            };
            number = number
                .checked_mul(base)
                .and_then(|shifted| shifted.checked_add(U256::from(limb)))
                .expect("eight limbs fit");
        }
        number
    }
}
