/**
 * The stand-in AI-Router of the end-to-end tests (see apps/server/test/fakeAiRouter.ts):
 * the test server uses it as AI_ROUTER_URL, so the AI features are on in every test.
 * By default the assistant answers "OK" and predictions are empty (nothing is shown);
 * tests script other answers with `POST /__script`.
 */
import { startFakeRouter } from '../apps/server/test/fakeAiRouter';

const port = Number(process.env.PORT ?? 4180);
const router = await startFakeRouter(process.env.AI_TOKEN ?? 'air_e2e', port);
router.replies = [{ text: ['OK'] }];
console.log(`fake AI-Router on ${router.url}`);
