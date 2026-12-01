# Bergwacht

**A post-quantum payment rollup on QoreChain: public settlement, sealed payment instructions, an always-on watchtower.**

Built for *Build Before Q-Day: The QoreChain Developer Fest*, Protocol Builders category. Testnet (`qorechain-diana`) only.

Work in progress: the full README, the threat model and the demo land before the deadline.

## Quick start

```sh
npm install
npm test                       # offline: sealing, binding, execution ignores sealed posts
node bin/bergwacht.mjs help
```

## Credits

- Rollup lifecycle follows QoreChain's Workshop 4 example
  ([qorechain/build-before-qday](https://github.com/qorechain/build-before-qday), Apache-2.0).
- [`@qorechain/rdk`](https://www.npmjs.com/package/@qorechain/rdk), [`@qorechain/sdk`](https://www.npmjs.com/package/@qorechain/sdk) (Apache-2.0).
- [`@noble/post-quantum`](https://github.com/paulmillr/noble-post-quantum) (MIT).

## License

Apache-2.0
