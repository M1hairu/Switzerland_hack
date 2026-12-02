## Fast exits (LP pays before finality, then collects)

### Cycle 1: through the LP account (`bergwacht fastexit` + `bergwacht lp`), `bergwacht-1`, 2026-12-01

The user's L2 withdrawal goes to the LP's address; the LP pays the user at once; after the batch is
final the LP executes the withdrawal and so recovers what it advanced. Each step is a transaction
listed in the table above.

| Step | When (UTC) | Tx |
|---|---|---|
| 1. ana withdraws 0.3 QOR on L2 to the LP (withdrawal #1), sealed "pay me here, fee 0.5 %" | 2026-12-01 20:15 | [F805B23C6B…](https://explore.qore.network/qorechain-diana/tx/F805B23C6B6932E5C960310A38392F6CCA2DD31A6AD8D476155AE75EF474574E) |
| 2. LP pays ana 0.2985 QOR, before batch 0 exists | 2026-12-01 20:16 | [BD58462ED8…](https://explore.qore.network/qorechain-diana/tx/BD58462ED8BDCB86423ED5B0C4C1E75C1C68D1D67504F6F1E541AA07E617B88D) |
| 3. batch 0 (carries withdrawal #1) submitted, challenge window 3600 s | 2026-12-01 20:16 | [C2749B0A6A…](https://explore.qore.network/qorechain-diana/tx/C2749B0A6A35F517A0F2DFDD522643E58AA25FFF23B06FFC39771BF42713FB02) |
| 4. batch 0 final; the LP (the `watcher` account) executes withdrawal #1: **0.3 QOR repays its 0.2985 QOR advance, the 0.0015 QOR difference is its fee** | 2026-12-01 21:17 | [8EFBFE2CCC…](https://explore.qore.network/qorechain-diana/tx/8EFBFE2CCCD413FFA14344EAD601BA5A827AC1E67E9BB3812D691E2E38C8C532) |

Steps by hand (the LP is run with `bergwacht lp`), one exit.

### Cycle 2: through `BergwachtExitVault`, `bergwacht-1`, 2026-12-02

Vault `0x8049a4d8d44221b4f38dc20109fe723f479a6a15` (quorum: auditor + EVM settler, threshold 2, LP = settler, fee 0.5 %).
Machine-readable: `evidence/exit-vault-live-diana.json` (exit 1, steps run one by one) and
`evidence/exit-vault-live-diana-2.json` (exit 2, steps taken by the unattended loop
`node scripts/fastexit-live.mjs run`, which only needs the user's request and the operator's batch).

| Step | Exit 1 (UTC) | Exit 2 (UTC) |
|---|---|---|
| deploy vault | 20:19 `0x7401cf9a8368095fbcc800c44517724e239840998d96aa6a7ef16a77888f4f2b` (no EVM explorer), window [F6A9F307C8…](https://explore.qore.network/qorechain-diana/tx/F6A9F307C89CEDB673F005318192DA4A4A57857A8339A3042687F88663307F43) | (same vault) |
| reserve 1 QOR (operator → vault) | 20:19 [9474C62F37…](https://explore.qore.network/qorechain-diana/tx/9474C62F37CF5BA468A2B143A02A65212616C4B7A72BBA6EBB470D977C6A3ADC) | (same) |
| ana's L2 withdrawal to the vault's exit address | 20:20 0.3 QOR [D24C5AA806…](https://explore.qore.network/qorechain-diana/tx/D24C5AA80612E059DC37A264C1D063EA69D4754BA95C16B8334CFD3BB6E89A11) | 21:23 0.21 QOR [B35140DC17…](https://explore.qore.network/qorechain-diana/tx/B35140DC17D1BB720A1182FBBF5F0D190EA26A25A1A135490BC7582467A6C2FD) |
| batch (operator, challenge window 3600 s) | batch 11, 20:20:23 [E1261AFB2D…](https://explore.qore.network/qorechain-diana/tx/E1261AFB2DD4931DDAD2A2E1104B12F3DBA2CC2776278322C9D8A77EEB18B446) | batch 13, 21:24:06 [0DFA83978B…](https://explore.qore.network/qorechain-diana/tx/0DFA83978BB27F1D10A09912BEDEABD215F881EFC63CBB44ABCEBB0BDF98D340) |
| 2 ML-DSA-87 attestations posted to the inbox | 20:20 [FE5C5408A9…](https://explore.qore.network/qorechain-diana/tx/FE5C5408A9482C5A35D759793BDB79D601075D651FD3F6126180633656A5BC92) | 21:24 [5595A0898E…](https://explore.qore.network/qorechain-diana/tx/5595A0898EA9477F8675176E78805738A24FB00C089A409EFD312A7FC5C404D3) |
| **vault `front` — user paid while the batch is still pending** | 20:21 paid 0.2985 QOR `0xeef8d7f8bb883b1b42a862665d60a38ffad8bd1f088d8ba85e3c0fb63e2a2ba1` (no EVM explorer) | 21:24 paid 0.20895 QOR `0xa56a0a34cde1eb76cbf0793046b0dc4cbc5f946f32ef4eb540f9c7cba97fba1f` (no EVM explorer) |
| batch final; the withdrawal is executed to the exit address (Merkle proof) | 21:22 [BAE5E74F0A…](https://explore.qore.network/qorechain-diana/tx/BAE5E74F0A718B5F08F25FB9183DEEEA41C554F46C2E8C649B0A9C108F566859) | 22:24 [B8F35FCDAF…](https://explore.qore.network/qorechain-diana/tx/B8F35FCDAF989DE7A2A03E1D46C2D33559C266ED04F1CFAE681C7ADECCF4A828) |
| **`sweep` — the exit address repays the vault** | 21:22 repaid 0.3 QOR `0x8cb7683582b5e71435871e349538451efd73342eababcb5c804c242f9b0a6c26` (no EVM explorer) | 22:25 repaid 0.21 QOR `0xdd51f1c0c226cc8269912f3227a08b9bfbbbbc343b835a18fdf7bc0b8eecaa69` (no EVM explorer) |

Scoped EVM windows opened for the EVM calls: front 1 [1D573A2E31…](https://explore.qore.network/qorechain-diana/tx/1D573A2E31429FD382E36DD523E71EB9659B2C39BDE3ACE78D3CC0C6C0267EF7), sweep 1 [76A14AC799…](https://explore.qore.network/qorechain-diana/tx/76A14AC7994C6F73B946F93DA0D1B25284290C8C8E6DA13D630B483141FCE268), front 2 [0366D5C1F8…](https://explore.qore.network/qorechain-diana/tx/0366D5C1F8FAE3E52CDE2851499E63E704DE1A75180BBDD1197E5CABDC96E75A), sweep 2 [8821C2BE0D…](https://explore.qore.network/qorechain-diana/tx/8821C2BE0D23F60E6295FD339A09BBC9CC887A49A89DA4AB1E80ED0F3428027E).

Vault accounting at the end: reserve 1 QOR + fees 0.0015 + 0.00105 = **1.00255 QOR**, `totalOwed` 0, `owed(ana)` 0, exit address 0.
The user was paid 60 minutes before finality (exit 1: 20:21 vs final 21:20:43). Replay: a second relayer
pass before finality returned `already-fronted` (no tx); after finality a fresh relayer returned
`batch-final` and a fresh sweeper `nothing-to-sweep` (no tx); the loop was killed and restarted after exit 2's front and
did not front again. Not shown: independent quorum members (both keys are ours), a service on the VPS.
