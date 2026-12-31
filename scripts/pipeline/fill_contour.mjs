// Reuse the viewer's triangulation library offline. Source indices
// preserve UVs and keep the new faces welded to the existing boundary.
import { readFileSync } from 'node:fs';
import { ShapeUtils, Vector2 } from 'three';

const points = JSON.parse(readFileSync(0,'utf8')).map(([x,y])=>new Vector2(x,y));
const faces = ShapeUtils.triangulateShape(points,[]);
if (faces.length !== points.length-2) throw new Error('Invalid shoreline contour');
process.stdout.write(JSON.stringify(faces.flat()));
