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
