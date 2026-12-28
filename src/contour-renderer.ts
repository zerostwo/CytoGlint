import type {ContourData} from './types';

type Point=[number,number];
type ContourCanvas=Pick<CanvasRenderingContext2D,'beginPath'|'moveTo'|'lineTo'|'closePath'|'stroke'|'fillRect'|'strokeStyle'|'fillStyle'|'lineWidth'>;
/** Paint engine geometry verbatim inside the caller's plot clip. No density estimation here. */
export function drawContour(ctx:ContourCanvas,contour:ContourData,toPixel:(point:Point)=>Point,showOutliers=true,color="#2563a6",weight=1):void {
  ctx.strokeStyle=color;ctx.fillStyle=color;ctx.lineWidth=weight;
  for(const line of contour.lines){
    if(line.points.length<2||line.points.some(point=>!point.every(Number.isFinite)))continue;
    const points=line.points.map(toPixel);
    if(points.some(point=>!point.every(Number.isFinite)))continue;
    ctx.beginPath();ctx.moveTo(...points[0]);for(const point of points.slice(1))ctx.lineTo(...point);
    if(line.closed)ctx.closePath();ctx.stroke();
  }
  if(!showOutliers)return;
  for(const point of contour.outliers){
    if(!point.every(Number.isFinite))continue;
    const [x,y]=toPixel(point);if(!Number.isFinite(x)||!Number.isFinite(y))continue;
    ctx.fillRect(x-.75,y-.75,1.5,1.5);
  }
}
