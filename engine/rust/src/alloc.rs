//! Splits the pool by weight, as docs/04 section 4 defines it.

use crate::Failure;
use crate::parse::Address;
use crate::twab::Weighted;
use crate::u256::U256;

#[derive(Debug, PartialEq, Eq)]
pub struct Payout {
    pub account: Address,
    pub weight: U256,
    pub amount: U256,
}

pub fn sum_weights(weights: &[Weighted]) -> Result<U256, Failure> {
    let mut sum = U256::ZERO;
    for weighted in weights {
        sum = sum
            .checked_add(weighted.weight)
            .ok_or(Failure::Overflow)?;
    }
    Ok(sum)
}

pub fn sum_amounts(payouts: &[Payout]) -> Result<U256, Failure> {
    let mut sum = U256::ZERO;
    for payout in payouts {
        sum = sum.checked_add(payout.amount).ok_or(Failure::Overflow)?;
    }
    Ok(sum)
}

/// Gives every account floor(pool * weight / whole), where `whole` is the sum of
/// all weights. An account that would get nothing or less than `min` is left out,
/// and nobody else gets its part.
pub fn allocate(
    pool: U256,
    min: U256,
    weights: &[Weighted],
    whole: U256,
) -> Result<Vec<Payout>, Failure> {
    let mut payouts = Vec::new();
    for weighted in weights {
        // A weight is at most `whole`, so the amount is at most the pool and fits.
        let amount = pool
            .mul_div(weighted.weight, whole)
            .ok_or(Failure::Overflow)?;
        if !amount.is_zero() && !amount.is_below(min) {
            payouts.push(Payout {
                account: weighted.account,
                weight: weighted.weight,
                amount,
            });
        }
    }
    Ok(payouts)
}

#[cfg(test)]
mod tests {
    use super::{Payout, allocate, sum_amounts, sum_weights};
    use crate::Failure;
    use crate::testing::Random;
    use crate::twab::Weighted;
    use crate::u256::U256;

    fn weighted(last: u8, weight: U256) -> Weighted {
        let mut account = [0; 20];
        account[19] = last;
        Weighted { account, weight }
    }

    /// Properties P1 to P4 of docs/04, on numbers small enough to check the formula
    /// with 128-bit integers.
    #[test]
    fn random_splits_keep_every_property() {
        let mut random = Random::new(4);
        for _ in 0..20_000 {
            let pool = 1 + (random.bits() >> random.below(64)) / 2;
            let min = if random.below(2) == 0 {
                0
            } else {
                random.bits() >> (10 + random.below(54))
            };
            let mut weights = Vec::new();
            let mut numbers = Vec::new();
            for last in 0..1 + random.below(30) {
                let weight = 1 + (random.bits() >> (8 + random.below(56)));
                weights.push(weighted(last as u8, U256::from(weight)));
                numbers.push(weight);
            }
            let whole: u64 = numbers.iter().sum();
            assert_eq!(sum_weights(&weights), Ok(U256::from(whole)));

            let (long_pool, long_min) = (U256::from(pool), U256::from(min));
            let payouts = allocate(long_pool, long_min, &weights, U256::from(whole));
            let payouts = payouts.expect("every amount fits");

            // P3 and P4: the formula, for each account once and in the given order.
            let mut expected = Vec::new();
            let mut total = 0;
            for (last, weight) in numbers.iter().enumerate() {
                let amount = u128::from(pool) * u128::from(*weight) / u128::from(whole);
                let amount = u64::try_from(amount).expect("at most the pool");
                if amount > 0 && amount >= min {
                    let Weighted { account, weight } = weighted(last as u8, U256::from(*weight));
                    expected.push(Payout {
                        account,
                        weight,
                        amount: U256::from(amount),
                    });
                    total += amount;
                }
            }
            assert_eq!(payouts, expected);
            assert_eq!(sum_amounts(&payouts), Ok(U256::from(total)));
            // P1 and P2
            assert!(total <= pool);
            assert!(min > 0 || pool - total < weights.len() as u64);
        }
    }

    #[test]
    fn multiplies_in_512_bits() {
        let almost = U256::MAX.checked_sub(U256::from(1)).expect("fits");
        let weights = [weighted(1, almost), weighted(2, U256::from(1))];
        let payouts = allocate(U256::MAX, U256::ZERO, &weights, U256::MAX);
        let payouts = payouts.expect("every amount fits");
        assert_eq!(payouts[0].amount, almost);
        assert_eq!(payouts[1].amount, U256::from(1));
        assert_eq!(sum_amounts(&payouts), Ok(U256::MAX));
    }

    #[test]
    fn a_payout_of_exactly_the_minimum_stays() {
        let weights = [weighted(1, U256::from(1)), weighted(2, U256::from(9))];
        let split = |min: u64| allocate(U256::from(100), U256::from(min), &weights, U256::from(10));
        assert_eq!(split(10).expect("every amount fits").len(), 2);
        assert_eq!(split(11).expect("every amount fits").len(), 1);
        assert_eq!(split(91).expect("every amount fits").len(), 0);
    }

    #[test]
    fn a_sum_above_256_bits_is_refused() {
        let weights = [weighted(1, U256::MAX), weighted(2, U256::from(1))];
        assert_eq!(sum_weights(&weights), Err(Failure::Overflow));
        assert_eq!(sum_weights(&weights[..1]), Ok(U256::MAX));
    }
}
