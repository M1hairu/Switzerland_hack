# On-chain evidence (testnet `qorechain-diana`)

Every transaction below is hybrid-signed (secp256k1 + ML-DSA-87). Explorer: https://explore.qore.network (Testnet).

## Accounts

| Role | Address |
|---|---|
| operator (sequencer, rollup creator) | `qor1mluuy0te6j5fg56p4tfg4s645jczemqn7laxrx` |
| watcher (independent watchtower) | `qor1ydnclwx5e88lsetuxfvku9ttejhxpys5h85h3x` |
| auditor | `qor1dc5hpum3874xecpm0ueqvjttxddvakwu0wl3y4` |
| ana (rollup user) | `qor16tgtpfmgkdnwjpjzfg80wvd55l7s7m6yq9953q` |
| ben (rollup user) | `qor1l9f6jnuwa6amsq6tdp7elu7vkfx0r7rk8q5lq4` |

## Setup

| Step | Tx |
|---|---|
| operator → watcher 3 QOR (first hybrid tx after ML-DSA-87 key registration with proof of possession) | [00EDCAED…](https://explore.qore.network/qorechain-diana/tx/00EDCAED6514C77F6C7A1967F1B93EA558E84A46557D75E184A0BBC7E5602AD8) |
| operator → auditor 3 QOR | [FDE92BF9…](https://explore.qore.network/qorechain-diana/tx/FDE92BF995DF2DB1186FE936AA8205543B1F197F6621E1FEF5A7C799FDEF4CDE) |
| operator → ana 3 QOR | [9A1FC9CB…](https://explore.qore.network/qorechain-diana/tx/9A1FC9CB037BEAE04E6076A69DDC1F0509F784E0D4F01F83D09D31694CB376CA) |
| operator → ben 3 QOR | [D4FC6F12…](https://explore.qore.network/qorechain-diana/tx/D4FC6F1297E1DB7FA9517C946BE41ABB01C38D5107C813AE586101B531D01F6D) |
| auditor registers ML-KEM-1024 key (fp `e1f2c7d8538e5d32…`), block 11104529 | [1E37FFB9…](https://explore.qore.network/qorechain-diana/tx/1E37FFB9DFA1BE8C9052C23E3E2C4860C94AAE97F8708124C7C250951B7E96DB) |
| ana registers ML-KEM-1024 key (fp `ceee2d9cec0cacb7…`), block 11104534 | [375D7F19…](https://explore.qore.network/qorechain-diana/tx/375D7F19E3CB67ACE15878A70EEF27931E3897E3FAD07CBFF0BEB04E1FF9F719) |
| ben registers ML-KEM-1024 key (fp `7cc8e5a15d540be5…`), block 11104540 | [00844077…](https://explore.qore.network/qorechain-diana/tx/00844077E8F3565A70F1829356B3A1F599F952D27F05BA10D06C8FF68FF02A16) |

## Rollup

Pending the testnet grant for the rollup stake (10,000 QOR) and submitter bond (1,000 QOR).
