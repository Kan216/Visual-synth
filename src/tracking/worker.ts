import type { TrackerRequest } from '../core/types';
import { Pipeline } from './pipeline';

const scope = self as unknown as DedicatedWorkerGlobalScope;
const pipeline = new Pipeline((message) => scope.postMessage(message));
scope.onmessage = (e: MessageEvent<TrackerRequest>) => void pipeline.handle(e.data);
