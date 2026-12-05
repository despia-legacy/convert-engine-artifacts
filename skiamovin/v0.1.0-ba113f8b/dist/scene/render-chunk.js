// Renders a range of frames into an in-memory MP4. Runs in Node worker threads and in browser workers.
import { BufferTarget, Mp4OutputFormat, Output, Quality, VideoSample, VideoSampleSource } from 'mediabunny';
import { videoSampleFromSurface } from "../media/index.js";
import { FrameRenderer } from "./renderer.js";
/** High quality with a target bitrate, since Chrome's constant-quality mode can take seconds to start on macOS. */
export const DEFAULT_VIDEO_QUALITY = new Quality({ quality: 'high', preferBitrate: true });
/** Wraps the frame just rendered as a VideoSample. */
export function frameSample(renderer, surface, timestamp, duration) {
    const bitmap = renderer.lastBitmap;
    if (bitmap) {
        renderer.lastBitmap = null;
        const sample = new VideoSample(new VideoFrame(bitmap, { timestamp: Math.round(timestamp * 1e6), duration: Math.round(duration * 1e6) }));
        bitmap.close();
        return sample;
    }
    return videoSampleFromSurface(surface, { timestamp, duration }, { maxInFlight: renderer.maxInFlight });
}
export async function renderChunk(comp, job, onFrame) {
    const renderer = new FrameRenderer(comp, {
        width: job.width,
        height: job.height,
        fit: job.fit,
        gpu: job.gpu,
        props: job.props,
        encode: true,
    });
    await renderer.init();
    const target = new BufferTarget();
    const output = new Output({ format: new Mp4OutputFormat(), target });
    const src = new VideoSampleSource({
        codec: job.codec,
        bitrate: job.bitrate ?? DEFAULT_VIDEO_QUALITY,
        keyFrameInterval: job.keyFrameInterval,
        bitrateMode: job.bitrateMode,
        hardwareAcceleration: job.hardwareAcceleration,
        latencyMode: 'quality',
    });
    output.addVideoTrack(src, { frameRate: job.fps });
    await output.start();
    try {
        for (let i = job.firstFrame; i < job.endFrame; i++) {
            const surface = await renderer.renderFrame(job.start + i / job.fps);
            // Chunk-local timestamps; the main thread offsets them when joining.
            const sample = frameSample(renderer, surface, (i - job.firstFrame) / job.fps, 1 / job.fps);
            await src.add(sample);
            sample.close();
            onFrame(i);
        }
        src.close();
        await output.finalize();
    }
    finally {
        await renderer.dispose();
    }
    return target.buffer;
}
//# sourceMappingURL=render-chunk.js.map