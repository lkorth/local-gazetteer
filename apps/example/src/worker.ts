import { createWorker } from '@local-gazetteer/server';
import config from '../gazetteer.config.js';

export default createWorker(config);
