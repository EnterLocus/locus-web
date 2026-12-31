import { rainField } from './rainField';

const layers = [rainField('wash'),rainField('taps'),rainField('drops')];
self.postMessage(layers, { transfer: layers.flat().map(a=>a.buffer) });
