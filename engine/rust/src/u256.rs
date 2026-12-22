//! Unsigned integers of 256 bits. A result that does not fit is reported as
//! `None` and never wraps around.

const LIMBS: usize = 8;

/// One more than the largest limb.
const BASE: u64 = 1 << 32;

/// 2^256 - 1 has this many decimal digits.
const MAX_DIGITS: usize = 78;

/// Eight limbs of 32 bits with the lowest first. The product of two limbs fits in
/// a `u64`, so no step needs a wider type.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct U256 {
    limbs: [u32; LIMBS],
}

impl U256 {
    pub const ZERO: U256 = U256 { limbs: [0; LIMBS] };
    pub const MAX: U256 = U256 {
        limbs: [u32::MAX; LIMBS],
    };

    pub fn is_zero(self) -> bool {
        self == U256::ZERO
    }

    pub fn is_below(self, other: U256) -> bool {
        let (_, below_zero) = self.wrapping_difference(other);
        below_zero
    }

    pub fn checked_add(self, other: U256) -> Option<U256> {
        let a = self.limbs;
        let b = other.limbs;
        let mut limbs = [0; LIMBS];
        let mut carry = 0;
        for i in 0..LIMBS {
            let sum = u64::from(a[i]) + u64::from(b[i]) + carry;
            limbs[i] = sum as u32;
            carry = sum >> 32;
        }
        if carry == 0 {
            Some(U256 { limbs })
        } else {
            None
        }
    }

    pub fn checked_sub(self, other: U256) -> Option<U256> {
        let (difference, below_zero) = self.wrapping_difference(other);
        if below_zero { None } else { Some(difference) }
    }

    pub fn checked_mul(self, other: U256) -> Option<U256> {
        let product = self.wide_product(other);
        let mut limbs = [0; LIMBS];
        for i in 0..LIMBS {
            if product[LIMBS + i] != 0 {
                return None;
            }
            limbs[i] = product[i];
        }
        Some(U256 { limbs })
    }

    /// floor(self * factor / divisor). The product is kept in full, so it may need
    /// up to 512 bits. `None` if the divisor is zero or the quotient does not fit.
    pub fn mul_div(self, factor: U256, divisor: U256) -> Option<U256> {
        if divisor.is_zero() {
            return None;
        }
        let product = self.wide_product(factor);
        let mut quotient = [0; LIMBS];
        let mut rest = U256::ZERO;
        // Long division in base two, from the highest bit of the product down.
        // After every step, quotient * divisor + rest is the part of the product
        // that has been read, and rest is below the divisor.
        let mut position = 32 * used_limbs(&product);
        while position > 0 {
            position -= 1;
            let limb = position / 32;
            let bit = position % 32;
            let (longer, carry) = rest.shift_in((product[limb] >> bit) & 1);
            let (difference, below_zero) = longer.wrapping_difference(divisor);
            // A carry stands for another 2^256, so the number is above any divisor
            // and the wrapped difference is the right one.
            if carry == 0 && below_zero {
                rest = longer;
            } else {
                if limb >= LIMBS {
                    return None;
                }
                quotient[limb] |= 1 << bit;
                rest = difference;
            }
        }
        Some(U256 { limbs: quotient })
    }

    /// Reads `0|[1-9][0-9]{0,77}`. `None` for any other text and above 2^256 - 1.
    pub fn from_decimal(text: &[u8]) -> Option<U256> {
        if text.is_empty() || text.len() > MAX_DIGITS || (text.len() > 1 && text[0] == b'0') {
            return None;
        }
        let mut limbs = [0; LIMBS];
        for &character in text {
            if !character.is_ascii_digit() {
                return None;
            }
            let mut carry = u64::from(character - b'0');
            for limb in &mut limbs {
                let value = u64::from(*limb) * 10 + carry;
                *limb = value as u32;
                carry = value >> 32;
            }
            if carry != 0 {
                return None;
            }
        }
        Some(U256 { limbs })
    }

    /// Appends the number in decimal.
    pub fn write_decimal(self, text: &mut Vec<u8>) {
        let start = text.len();
        let mut limbs = self.limbs;
        loop {
            let mut remainder = 0;
            let mut i = LIMBS;
            while i > 0 {
                i -= 1;
                let value = remainder * BASE + u64::from(limbs[i]);
                limbs[i] = (value / 10) as u32;
                remainder = value % 10;
            }
            text.push(b'0' + remainder as u8);
            if limbs == [0; LIMBS] {
                break;
            }
        }
        // The lowest digit came out first.
        text[start..].reverse();
    }

    pub fn to_be_bytes(self) -> [u8; 32] {
        let limbs = self.limbs;
        let mut bytes = [0; 32];
        for i in 0..32 {
            bytes[i] = (limbs[(31 - i) / 4] >> (8 * ((31 - i) % 4))) as u8;
        }
        bytes
    }

    /// The difference modulo 2^256, and whether it went below zero.
    fn wrapping_difference(self, other: U256) -> (U256, bool) {
        let a = self.limbs;
        let b = other.limbs;
        let mut limbs = [0; LIMBS];
        let mut borrow = 0;
        for i in 0..LIMBS {
            // Adding the base first keeps every step at zero or above.
            let difference = BASE + u64::from(a[i]) - u64::from(b[i]) - borrow;
            limbs[i] = difference as u32;
            borrow = 1 - (difference >> 32);
        }
        (U256 { limbs }, borrow == 1)
    }

    /// The whole product, which always fits in sixteen limbs.
    fn wide_product(self, other: U256) -> [u32; 2 * LIMBS] {
        let a = self.limbs;
        let b = other.limbs;
        let mut product = [0; 2 * LIMBS];
        for i in 0..LIMBS {
            let mut carry = 0;
            for j in 0..LIMBS {
                // At most (2^32 - 1)^2 + 2 * (2^32 - 1), which is 2^64 - 1.
                let sum = u64::from(a[i]) * u64::from(b[j]) + u64::from(product[i + j]) + carry;
                product[i + j] = sum as u32;
                carry = sum >> 32;
            }
            product[i + LIMBS] = carry as u32;
        }
        product
    }

    /// 2 * self + bit modulo 2^256, and the bit that no longer fits.
    fn shift_in(self, bit: u32) -> (U256, u32) {
        let mut limbs = self.limbs;
        let mut carry = bit;
        for limb in &mut limbs {
            let highest = *limb >> 31;
            *limb = (*limb << 1) | carry;
            carry = highest;
        }
        (U256 { limbs }, carry)
    }
}

impl From<u64> for U256 {
    fn from(value: u64) -> U256 {
        let mut limbs = [0; LIMBS];
        limbs[0] = value as u32;
        limbs[1] = (value >> 32) as u32;
        U256 { limbs }
    }
}

/// The number of limbs without the zeros at the top.
fn used_limbs(number: &[u32; 2 * LIMBS]) -> usize {
    let mut used = 2 * LIMBS;
    while used > 0 && number[used - 1] == 0 {
        used -= 1;
    }
    used
}

#[cfg(test)]
mod tests {
    use super::{LIMBS, U256};
    use crate::testing::Random;

    const MAX: &str =
        "115792089237316195423570985008687907853269984665640564039457584007913129639935";

    fn number(text: &str) -> U256 {
        U256::from_decimal(text.as_bytes()).expect("a number")
    }

    fn text_of(value: U256) -> String {
        let mut text = Vec::new();
        value.write_decimal(&mut text);
        String::from_utf8(text).expect("digits")
    }

    fn power_of_two(exponent: usize) -> U256 {
        let mut limbs = [0; LIMBS];
        limbs[exponent / 32] = 1 << (exponent % 32);
        U256 { limbs }
    }

    /// The eight highest limbs of a product and the eight lowest ones.
    fn halves(product: [u32; 2 * LIMBS]) -> (U256, U256) {
        let mut high = U256::ZERO;
        let mut low = U256::ZERO;
        low.limbs.copy_from_slice(&product[..LIMBS]);
        high.limbs.copy_from_slice(&product[LIMBS..]);
        (high, low)
    }

    #[test]
    fn reads_and_writes_decimal_text() {
        let known = [
            (U256::ZERO, "0"),
            (U256::from(1), "1"),
            (U256::from(10), "10"),
            (U256::from(1_000_000_007), "1000000007"),
            (power_of_two(32), "4294967296"),
            (power_of_two(64), "18446744073709551616"),
            (power_of_two(128), "340282366920938463463374607431768211456"),
            (
                power_of_two(255),
                "57896044618658097711785492504343953926634992332820282019728792003956564819968",
            ),
            (U256::MAX, MAX),
        ];
        for (value, text) in known {
            assert_eq!(number(text), value);
            assert_eq!(text_of(value), text);
        }
    }

    #[test]
    fn rejects_text_that_is_not_a_plain_number() {
        let above_max = MAX.replace("9935", "9936");
        let nines = "9".repeat(78);
        let long = "1".repeat(79);
        let wrong = [
            "", "00", "01", "-1", "+1", " 1", "1 ", "1a", "a", "0x1", "1.0", "1_0", "/", ":",
            &above_max, &nines, &long,
        ];
        for text in wrong {
            assert_eq!(U256::from_decimal(text.as_bytes()), None, "{text}");
        }
    }

    #[test]
    fn carries_and_borrows_cross_every_limb() {
        let one = U256::from(1);
        for exponent in 1..256 {
            let power = power_of_two(exponent);
            let below = power.checked_sub(one).expect("above zero");
            assert!(below.is_below(power));
            assert!(!power.is_below(below));
            assert_eq!(below.checked_add(one), Some(power));
            assert_eq!(below.checked_sub(power), None);
            assert_eq!(power.checked_sub(below), Some(one));
        }
    }

    #[test]
    fn sums_and_differences_stop_at_the_limits() {
        let one = U256::from(1);
        assert_eq!(U256::MAX.checked_add(U256::ZERO), Some(U256::MAX));
        assert_eq!(U256::MAX.checked_add(one), None);
        assert_eq!(U256::MAX.checked_add(U256::MAX), None);
        assert_eq!(power_of_two(255).checked_add(power_of_two(255)), None);
        assert_eq!(U256::ZERO.checked_sub(U256::ZERO), Some(U256::ZERO));
        assert_eq!(U256::ZERO.checked_sub(one), None);
        assert_eq!(U256::ZERO.checked_sub(U256::MAX), None);
        assert_eq!(U256::MAX.checked_sub(U256::MAX), Some(U256::ZERO));
        assert!(!U256::ZERO.is_below(U256::ZERO));
        assert!(U256::ZERO.is_below(one));
        assert!(!U256::MAX.is_below(U256::MAX));
        assert!(U256::ZERO.is_zero());
        assert!(!power_of_two(255).is_zero());
    }

    #[test]
    fn products_fit_in_256_bits_or_are_refused() {
        for a in 0..256 {
            for b in 0..256 {
                let expected = if a + b < 256 {
                    Some(power_of_two(a + b))
                } else {
                    None
                };
                assert_eq!(power_of_two(a).checked_mul(power_of_two(b)), expected);
            }
        }
        assert_eq!(U256::MAX.checked_mul(U256::ZERO), Some(U256::ZERO));
        assert_eq!(U256::MAX.checked_mul(U256::from(1)), Some(U256::MAX));
        assert_eq!(U256::MAX.checked_mul(U256::from(2)), None);

        // (2^128 - 1)^2 = 2^256 - 2^129 + 1, just below the limit.
        let root = power_of_two(128).checked_sub(U256::from(1)).expect("fits");
        let square = U256::MAX
            .checked_sub(power_of_two(129))
            .and_then(|value| value.checked_add(U256::from(2)));
        assert_eq!(root.checked_mul(root), square);
    }

    #[test]
    fn mul_div_keeps_all_512_bits() {
        let max = U256::MAX;
        let almost = max.checked_sub(U256::from(1)).expect("fits");
        // Both come from docs/04 section 10.
        assert_eq!(max.mul_div(almost, max), Some(almost));
        assert_eq!(max.mul_div(max, max), Some(max));

        assert_eq!(almost.mul_div(almost, max), max.checked_sub(U256::from(2)));
        assert_eq!(max.mul_div(U256::from(1), max), Some(U256::from(1)));
        assert_eq!(almost.mul_div(U256::from(1), max), Some(U256::ZERO));
        assert_eq!(max.mul_div(U256::from(1), U256::from(1)), Some(max));
        assert_eq!(max.mul_div(U256::ZERO, max), Some(U256::ZERO));
        assert_eq!(max.mul_div(max, almost), None);
        assert_eq!(max.mul_div(max, U256::from(1)), None);
        assert_eq!(max.mul_div(max, U256::ZERO), None);
        assert_eq!(U256::ZERO.mul_div(U256::ZERO, U256::ZERO), None);

        // Divisors just above 2^255 make the rest outgrow 256 bits on the way.
        let half = power_of_two(255);
        let above_half = half.checked_add(U256::from(1)).expect("fits");
        assert_eq!(half.mul_div(above_half, above_half), Some(half));
        assert_eq!(
            max.mul_div(half, above_half),
            max.checked_sub(U256::from(2))
        );
    }

    #[test]
    fn mul_div_is_the_exact_floor() {
        let mut random = Random::new(1);
        for _ in 0..200_000 {
            let a = random.number();
            let b = random.number();
            let divisor = random.number();
            let product = a.wide_product(b);
            let (high, _) = halves(product);
            match a.mul_div(b, divisor) {
                // A quotient above 256 bits is the same as a high half that is not
                // below the divisor.
                None => assert!(!high.is_below(divisor)),
                Some(quotient) => {
                    assert!(high.is_below(divisor));
                    // product - quotient * divisor has to be at least zero and below
                    // the divisor.
                    let covered = quotient.wide_product(divisor);
                    let mut rest = [0; 2 * LIMBS];
                    let mut borrow = 0;
                    for i in 0..2 * LIMBS {
                        let difference = i64::from(product[i]) - i64::from(covered[i]) - borrow;
                        rest[i] = difference as u32;
                        borrow = i64::from(difference < 0);
                    }
                    assert_eq!(borrow, 0);
                    let (high_rest, rest) = halves(rest);
                    assert!(high_rest.is_zero() && rest.is_below(divisor));
                }
            }
        }
    }

    #[test]
    fn agrees_with_128_bit_arithmetic() {
        let mut random = Random::new(2);
        for _ in 0..100_000 {
            let a = random.bits() >> random.below(64);
            let b = random.bits() >> random.below(64);
            let c = random.bits() >> random.below(64);
            let (wide_a, wide_b) = (u128::from(a), u128::from(b));
            let (long_a, long_b) = (U256::from(a), U256::from(b));
            let sum = long_a.checked_add(long_b).expect("fits");
            let product = long_a.checked_mul(long_b).expect("fits");
            assert_eq!(text_of(sum), (wide_a + wide_b).to_string());
            assert_eq!(text_of(product), (wide_a * wide_b).to_string());
            assert_eq!(long_a.checked_sub(long_b), a.checked_sub(b).map(U256::from));
            assert_eq!(long_a.is_below(long_b), a < b);
            if c != 0 {
                let quotient = long_a.mul_div(long_b, U256::from(c)).expect("fits");
                let expected = wide_a * wide_b / u128::from(c);
                assert_eq!(text_of(quotient), expected.to_string());
            }
        }
    }

    #[test]
    fn writes_the_highest_byte_first() {
        assert_eq!(U256::ZERO.to_be_bytes(), [0; 32]);
        assert_eq!(U256::MAX.to_be_bytes(), [0xff; 32]);
        let mut expected = [0; 32];
        expected[23..].copy_from_slice(&[1, 0x01, 0x23, 0x45, 0x67, 0x89, 0xab, 0xcd, 0xef]);
        let value = U256::from(0x0123_4567_89ab_cdef).checked_add(power_of_two(64));
        assert_eq!(value.expect("fits").to_be_bytes(), expected);
    }
}
