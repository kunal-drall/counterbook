import { encodeAbiParameters, type Hex } from 'viem';
import { describe, expect, it } from 'vitest';
import {
  CORE_ACTION,
  CORE_ACTION_SPECS,
  decodeCoreAction,
  encodeCancelByCloid,
  encodeCancelByOid,
  encodeCoreAction,
  encodeLimitOrder,
  encodeSpotSend,
  SPOT_DEX,
  type CoreActionId,
} from '../src';

const A = '0x1111111111111111111111111111111111111111' as const;
const B = '0x2222222222222222222222222222222222222222' as const;

describe('byte layout (docs: version | uint24 action id BE | abi.encode)', () => {
  it('matches the docs CoreWriterCaller example for action 7', () => {
    const data = encodeCoreAction(7, [1_000_000n, true]);
    expect(data.slice(0, 10)).toBe('0x01000007');
    expect(`0x${data.slice(10)}`).toBe(encodeAbiParameters([{ type: 'uint64' }, { type: 'bool' }], [1_000_000n, true]));
  });

  it('limit order equals CoreActions.limitOrder / CoreWriterLib.placeLimitOrder encoding', () => {
    const data = encodeLimitOrder({ asset: 10107, isBuy: true, limitPx: 6_284_500_000n, sz: 16_000_000n, tif: 'ALO', cloid: 0xabcn });
    const payload = encodeAbiParameters(
      [{ type: 'uint32' }, { type: 'bool' }, { type: 'uint64' }, { type: 'uint64' }, { type: 'bool' }, { type: 'uint8' }, { type: 'uint128' }],
      [10107, true, 6_284_500_000n, 16_000_000n, false, 1, 0xabcn],
    );
    expect(data).toBe(`0x01000001${payload.slice(2)}`);
    expect((data.length - 2) / 2).toBe(4 + 7 * 32);
  });

  it('cancel by cloid and spot send', () => {
    expect(encodeCancelByCloid({ asset: 10107, cloid: 5n }).slice(0, 10)).toBe('0x0100000b');
    expect(encodeCancelByOid({ asset: 10107, oid: 5n }).slice(0, 10)).toBe('0x0100000a');
    expect(encodeSpotSend({ destination: B, token: 150, wei: 1n }).slice(0, 10)).toBe('0x01000006');
  });

  it('rejects bad tif', () => {
    // @ts-expect-error invalid tif on purpose
    expect(() => encodeLimitOrder({ asset: 1, isBuy: true, limitPx: 1n, sz: 1n, tif: 4 })).toThrow();
  });
});

describe('decodeCoreAction', () => {
  it('limit order with human-readable fields', () => {
    const d = decodeCoreAction(
      encodeLimitOrder({ asset: 10107, isBuy: false, limitPx: 6_284_600_000n, sz: 150_000_000n, tif: 1, cloid: 0x1234n }),
    );
    expect(d.ok).toBe(true);
    if (!d.ok) return;
    expect(d.actionId).toBe(1);
    expect(d.name).toBe('limitOrder');
    expect(d.args.limitPx).toBe(6_284_600_000n);
    const f = Object.fromEntries(d.fields.map((x) => [x.name, x.display]));
    expect(f).toMatchObject({
      asset: '10107 (spot @107)',
      isBuy: 'sell',
      limitPx: '62.846',
      sz: '1.5',
      encodedTif: '1 (ALO)',
      cloid: '0x00000000000000000000000000001234',
    });
    expect(d.summary).toBe('Limit order: SELL 1.5 @ 62.846 asset 10107 (spot @107) 1 (ALO) cloid 0x00000000000000000000000000001234');
  });

  it('spot send shows token amounts for known tokens', () => {
    const d = decodeCoreAction(encodeSpotSend({ destination: B, token: 150, wei: 150_000_000n }));
    expect(d.ok && d.fields.find((x) => x.name === 'wei')?.display).toBe('1.5 HYPE');
    const usdc = decodeCoreAction(encodeSpotSend({ destination: '0x2000000000000000000000000000000000000000', token: 0, wei: 1_000_000_000n }));
    expect(usdc.ok && usdc.fields.find((x) => x.name === 'wei')?.display).toBe('10 USDC');
    const unknown = decodeCoreAction(encodeSpotSend({ destination: B, token: 999, wei: 7n }));
    expect(unknown.ok && unknown.fields.find((x) => x.name === 'wei')?.display).toBe('7 wei (raw)');
  });

  const samples: Record<CoreActionId, readonly unknown[]> = {
    1: [10107, true, 1n, 2n, false, 3, 4n],
    2: [A, true, 5n],
    3: [A, 100_000_000n, false],
    4: [100_000_000n],
    5: [1n],
    6: [B, 150n, 3n],
    7: [9n, false],
    8: [150n, 1, 7n],
    9: [A, 'bot'],
    10: [10107, 42n],
    11: [10107, 43n],
    12: [10n, A],
    13: [A, '0x0000000000000000000000000000000000000000', SPOT_DEX, 0, 150n, 9n],
    15: [1, 0n, 0n],
    16: [A, 2],
    17: [0, 0, 7, 100n],
  };

  it('covers every documented action id', () => {
    expect(Object.keys(CORE_ACTION_SPECS).map(Number).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 15, 16, 17]);
    expect(Object.values(CORE_ACTION).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 15, 16, 17]);
  });

  for (const [id, values] of Object.entries(samples)) {
    it(`round trip action ${id} (${CORE_ACTION_SPECS[Number(id) as CoreActionId].name})`, () => {
      const data = encodeCoreAction(Number(id) as CoreActionId, values);
      const d = decodeCoreAction(data);
      expect(d.ok).toBe(true);
      if (!d.ok) return;
      expect(d.actionId).toBe(Number(id));
      expect(d.version).toBe(1);
      const decoded = d.fields.map((f) => f.value);
      const norm = (v: unknown) => (typeof v === 'string' ? v.toLowerCase() : typeof v === 'number' ? BigInt(v) : v);
      expect(decoded.map(norm)).toEqual(values.map(norm));
      expect(encodeCoreAction(d.actionId, decoded)).toBe(data);
      for (const f of d.fields) expect(typeof f.display).toBe('string');
    });
  }

  it('human-readable enums', () => {
    const disp = (data: Hex, name: string) => {
      const d = decodeCoreAction(data);
      return d.ok ? d.fields.find((f) => f.name === name)?.display : undefined;
    };
    expect(disp(encodeCoreAction(13, samples[13]), 'sourceDex')).toBe('4294967295 (spot)');
    expect(disp(encodeCoreAction(15, samples[15]), 'encodedOperation')).toBe('1 (Withdraw)');
    expect(disp(encodeCoreAction(15, samples[15]), 'wei')).toBe('0 (maximal)');
    expect(disp(encodeCoreAction(12, samples[12]), 'maxFeeRate')).toBe('10 decibps (0.010%)');
    expect(disp(encodeCoreAction(8, samples[8]), 'encodedFinalizeEvmContractVariant')).toBe('1 (Create)');
    expect(disp(encodeCoreAction(16, samples[16]), 'abstraction')).toBe('2 (unifiedAccount)');
    expect(disp(encodeCoreAction(4, samples[4]), 'wei')).toBe('1 HYPE');
  });

  it('returns typed errors instead of throwing', () => {
    expect(decodeCoreAction('0x01')).toMatchObject({ ok: false });
    expect(decodeCoreAction('0x02000001')).toMatchObject({ ok: false, version: 2, error: 'unsupported encoding version 2' });
    expect(decodeCoreAction('0x0100000e')).toMatchObject({ ok: false, actionId: 14, error: 'unknown action id 14' });
    expect(decodeCoreAction('0x01000001deadbeef')).toMatchObject({ ok: false, actionId: 1 });
    expect(decodeCoreAction('nothex' as Hex)).toMatchObject({ ok: false });
  });

  it('decodes a real RawAction payload seen on mainnet (action 13, send asset)', () => {
    // RawAction.data emitted by CoreWriter for the CoreDepositWallet (user 0x6b9e...0a24),
    // tx 0x404a0fa1a034ff94f640096a95cb878744be7063bfbf5ed817580cb483f1916c on 999 (2026-11-28)
    const data: Hex =
      '0x0100000d0000000000000000000000002c1ae738af74d2f2ebf9ae42bf9fa82e634acbe9000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000ffffffff00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000177f3dbbc0';
    const d = decodeCoreAction(data);
    expect(d.ok).toBe(true);
    if (!d.ok) return;
    expect(d.name).toBe('sendAsset');
    expect(d.args.sourceDex).toBe(SPOT_DEX);
    expect(d.args.destinationDex).toBe(0);
    expect(d.args.token).toBe(0n);
    expect(d.fields.find((f) => f.name === 'wei')?.display).toBe('1009.19 USDC');
  });
});
