import { describe } from 'vitest';
import { LIVE_TEST_LIMIT_MS } from '../live-upstream.test-helper.js';
import { describeGatewayContract } from './gateway-contract.js';
import { upstreamDirectory, useLiveGateway } from './live-gateway.test-helper.js';

describe
  .skipIf(upstreamDirectory === undefined)
  .concurrent(
    '[contract-tests] the gateway on real upstream (skipped unless UNLISTED_UPSTREAM_DIR is set)',
    { timeout: LIVE_TEST_LIMIT_MS },
    () => {
      const { createHarness } = useLiveGateway();
      describeGatewayContract(createHarness, ['stopped-send']);
    },
  );
