import { unzipSync } from 'fflate';
import { openTrack, decodeTrack, closeTrack } from '@mgz-dev/alac';
import index from './roomTracks.json';

/** No fetch path. Only user-selected, locally reviewed files reach this
 * worker. Authenticate the whole archive before parsing even its directory. */
async function unpack(file: File) {
  const options = [...index.tracks,index.bundle];
  if (!options.some(t=>t.bytes===file.size)) throw new Error('Unrecognized file');
  const bytes = await file.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256',bytes);
  const hex = Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
  const tracks = index.tracks.filter(t=>t.sha256===hex || index.bundle.sha256===hex);
  if (!tracks.length) throw new Error('Unknown revision');
  const entries = unzipSync(new Uint8Array(bytes),{filter: entry => tracks.some(t=>t.path===entry.name)});
  return tracks.map(t=>{
    const data=entries[t.path];
    if (!data) throw new Error('Missing source');
    return {room:t.room, clip:new Uint8Array(data).buffer};
  });
}

function decode(clip: ArrayBuffer) {
  const track = openTrack(new Uint8Array(clip));
  if (!track) throw new Error('Unsupported track');
  try {
    const {sampleRate,channels,bits,samples}=track;
    if (channels!==2 || sampleRate!==44100 || ![16,24].includes(bits) || samples>44100*90) {
      throw new Error('Unexpected audio format');
    }
    const out = [new Float32Array(samples),new Float32Array(samples)];
    const step=bits/8;
    // Keep the temporary WASM memory small. No lossy encoding, encoder
    // padding, or HTML media seek at the loop point.
    for(let pos=0;pos<samples;pos+=65536) {
      const n=Math.min(samples-pos,65536);
      const pcm=decodeTrack(track,pos,n);
      if(pcm.length!==n*2*step) throw new Error('Truncated track');
      let i=0;
      for(let j=0;j<n;j++) for(let ch=0;ch<2;ch++) {
        const sample=bits===16 ? (pcm[i]<<16)|(pcm[i+1]<<24) :
          (pcm[i]<<8)|(pcm[i+1]<<16)|(pcm[i+2]<<24);
        out[ch][pos+j]=sample/2147483648;
        i+=step;
      }
    }
    self.postMessage({sampleRate,out},{transfer:out.map(c=>c.buffer)});
  } finally {
    closeTrack(track);
  }
}

self.onmessage = async ({data}: MessageEvent<{file:File}|{clip:ArrayBuffer}>)=>{
  try {
    if ('file' in data) {
      const entries=await unpack(data.file);
      self.postMessage(entries,{transfer:entries.map(e=>e.clip)});
    } else decode(data.clip);
  } catch { self.postMessage(null); }
};
