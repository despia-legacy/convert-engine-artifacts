// Node worker thread that renders a range of frames into an MP4 in memory.
import { parentPort, workerData } from 'node:worker_threads';
import { init } from "../index.js";
import { CompositionModule } from "./composition.js";
import { renderChunk } from "./render-chunk.js";
async function run(job) {
    await init();
    const comp = await new CompositionModule(job.moduleUrl, job.exportName).load();
    return renderChunk(comp, job, (frame) => parentPort.postMessage({ type: 'progress', frame }));
}
run(workerData).then((buffer) => parentPort.postMessage({ type: 'done', buffer }, [buffer]), (e) => parentPort.postMessage({ type: 'error', message: String(e?.stack ?? e) }));
//# sourceMappingURL=render-worker.js.map