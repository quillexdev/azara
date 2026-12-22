//! The Merkle tree of docs/04 section 7. It has the same root as StandardMerkleTree
//! in @openzeppelin/merkle-tree 1.0.8, which is what the contract verifies.

use crate::keccak::{Hash, keccak256};
use crate::parse::Address;
use crate::u256::U256;

/// abi.encode(chainId, distributor, epochId, account, amount): five words of 32
/// bytes, with the addresses at the end of theirs.
pub fn encode_leaf(
    chain_id: U256,
    distributor: &Address,
    epoch_id: U256,
    account: &Address,
    amount: U256,
) -> [u8; 160] {
    let mut bytes = [0; 160];
    bytes[0..32].copy_from_slice(&chain_id.to_be_bytes());
    bytes[44..64].copy_from_slice(distributor);
    bytes[64..96].copy_from_slice(&epoch_id.to_be_bytes());
    bytes[108..128].copy_from_slice(account);
    bytes[128..160].copy_from_slice(&amount.to_be_bytes());
    bytes
}

/// A leaf is hashed twice, so that it can never pass for an inner node.
pub fn hash_leaf(encoded: &[u8; 160]) -> Hash {
    keccak256(&keccak256(encoded))
}

/// The lower hash goes first, so a proof does not have to say which side is which.
pub fn hash_pair(a: &Hash, b: &Hash) -> Hash {
    let (first, second) = if a <= b { (a, b) } else { (b, a) };
    let mut bytes = [0; 64];
    bytes[0..32].copy_from_slice(first);
    bytes[32..64].copy_from_slice(second);
    keccak256(&bytes)
}

/// Every node of the tree. The sorted leaves come first and the root is last. The
/// tree of an empty list is empty.
///
/// docs/04 numbers the nodes from the root. This is the same list back to front:
/// node i here is `tree[2n - 2 - i]` there. That way the parent of the next two
/// nodes is always the next one to be added.
pub fn build_tree(leaves: Vec<Hash>) -> Vec<Hash> {
    let mut nodes = leaves;
    nodes.sort_unstable();
    let mut next = 0;
    while next + 1 < nodes.len() {
        let parent = hash_pair(&nodes[next], &nodes[next + 1]);
        nodes.push(parent);
        next += 2;
    }
    nodes
}

#[cfg(test)]
mod tests {
    use super::{build_tree, hash_pair};
    use crate::keccak::{Hash, keccak256};

    fn leaves(count: usize) -> Vec<Hash> {
        let mut leaves = Vec::new();
        for i in 0..count {
            leaves.push(keccak256(&i.to_be_bytes()));
        }
        leaves
    }

    /// Steps 2 to 5 of docs/04 section 7, word for word.
    fn tree_of_the_specification(mut leaves: Vec<Hash>) -> Vec<Hash> {
        leaves.sort();
        let n = leaves.len();
        let mut tree = vec![[0; 32]; 2 * n - 1];
        for (i, leaf) in leaves.iter().enumerate() {
            tree[2 * n - 2 - i] = *leaf;
        }
        for i in (0..n - 1).rev() {
            tree[i] = hash_pair(&tree[2 * i + 1], &tree[2 * i + 2]);
        }
        tree
    }

    #[test]
    fn has_the_nodes_of_the_specification_back_to_front() {
        for count in 1..70 {
            let mut expected = tree_of_the_specification(leaves(count));
            expected.reverse();
            assert_eq!(build_tree(leaves(count)), expected, "{count} leaves");
        }
    }

    /// Property P5 of docs/04.
    #[test]
    fn every_proof_leads_to_the_root() {
        for count in 1..70 {
            let nodes = build_tree(leaves(count));
            let root = nodes.last().expect("the tree is not empty");
            let tree = tree_of_the_specification(leaves(count));
            for leaf in count - 1..2 * count - 1 {
                // Step 6 of docs/04 section 7: collect the siblings on the way up.
                let mut hash = tree[leaf];
                let mut at = leaf;
                while at > 0 {
                    let sibling = if at % 2 == 1 { at + 1 } else { at - 1 };
                    hash = hash_pair(&hash, &tree[sibling]);
                    at = (at - 1) / 2;
                }
                assert_eq!(hash, *root, "leaf {leaf} of {count}");
            }
        }
    }

    #[test]
    fn does_not_depend_on_the_order_of_the_leaves() {
        let mut turned = leaves(9);
        turned.reverse();
        assert_eq!(build_tree(turned), build_tree(leaves(9)));
    }

    #[test]
    fn an_empty_tree_has_no_root() {
        assert_eq!(build_tree(Vec::new()).last(), None);
    }
}
