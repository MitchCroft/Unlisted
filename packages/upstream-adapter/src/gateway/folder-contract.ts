import { describe, expect, it } from 'vitest';
import { EVERY_METHOD } from './every-method.test-helper.js';
import type { CreateGatewayHarness } from './gateway-contract.js';

export function describeFolderContract(create: CreateGatewayHarness): void {
  describe('[isolation-rule-1] a person without a folder', () => {
    it('is refused by every method when the folder is gone, and gets no new one', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      await harness.writeLetters();
      expect((await gateway.readRecord(person)).waiting).toHaveLength(2);

      harness.loseFolder();
      for (const [method, call] of EVERY_METHOD) {
        await expect(call(gateway, person), method).rejects.toMatchObject({
          name: 'PersonFolderError',
          problem: 'missing',
        });
        expect(harness.hasFolder(person), method).toBe(false);
      }
    });

    it('is refused by every method when the folder was never made, and gets none', async (test) => {
      const harness = await create(test.onTestFinished);
      for (const [method, call] of EVERY_METHOD) {
        await expect(
          call(harness.gateway, harness.personWithoutFolder),
          method,
        ).rejects.toMatchObject({ name: 'PersonFolderError', problem: 'never-made' });
        expect(harness.hasFolder(harness.personWithoutFolder), method).toBe(false);
      }
    });
  });
}
