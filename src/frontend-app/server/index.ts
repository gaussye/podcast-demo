import { createApp } from './app';
import { loadConfig } from './config';

const config = loadConfig();
const app = createApp();

app.listen(config.port, () => {
  // eslint-disable-next-line no-console
  console.log(`Podcast Studio server listening on http://localhost:${config.port}`);
});
