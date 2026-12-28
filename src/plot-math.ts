export { formatNumber } from './display-number.ts';
import type {Gate, GeometricGate, PlotKind, PlotSettings, Transform, Shape} from './types';
import {isGeometricGate} from './types.ts';
import {moveQuadrant,quadrant,tiltArm} from './quadrant-gates.ts';

export function transformMatches(a:Transform,b:Transform):boolean {
  if(a.type!==b.type)return false;
  if(a.type==='asinh'&&b.type==='asinh')return a.cofactor===b.cofactor;
  if(a.type==='logicle'&&b.type==='logicle')return a.t===b.t&&a.w===b.w&&a.m===b.m&&a.a===b.a;
  return true;
}
export const gateMatches = (gate:Gate,settings:PlotSettings) => isGeometricGate(gate) && gate.x===settings.x && gate.y===settings.y && transformMatches(gate.x_transform,settings.x_transform) && transformMatches(gate.y_transform,settings.y_transform);

// A native grid rule belongs to the gate, not its Shape. Never drop an
// unknown rule or silently reinterpret a grid as a continuous polygon.
// The engine checks the exact area and raster bounds on submission.
export function supportedPolygonRule({ shape, polygon_rule }: GeometricGate, kind: PlotKind) {
  if ("polygon_rule" in shape) return false;
  if (polygon_rule === undefined) return true;
  return polygon_rule === "ncf_grid_v1" && kind !== "histogram" && kind !== "spectrum" &&
    shape.type === "polygon" && Array.isArray(shape.vertices) && shape.vertices.length >= 3 &&
    shape.vertices.every(p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite));
}

export function dataToPixel(point:[number,number],bounds:readonly number[],area:{left:number;top:number;width:number;height:number}):[number,number]{
  return [area.left+(point[0]-bounds[0])/(bounds[1]-bounds[0])*area.width,area.top+area.height-(point[1]-bounds[2])/(bounds[3]-bounds[2])*area.height];
}
export function pixelToData(point:[number,number],bounds:readonly number[],area:{left:number;top:number;width:number;height:number}):[number,number]{
  return [bounds[0]+(point[0]-area.left)/area.width*(bounds[1]-bounds[0]),bounds[2]+(area.top+area.height-point[1])/area.height*(bounds[3]-bounds[2])];
}
/** Move geometry in the plot's transformed coordinate system; never edit event data. */
export function translateShape(shape:Shape,dx:number,dy:number):Shape {
  if(shape.type==='quadrant'||(shape.type==='rectangle'&&quadrant(shape)))return moveQuadrant(shape,dx,dy);
  if(shape.type==='range')return {...shape,min:shape.min+dx,max:shape.max+dx};
  if(shape.type==='rectangle')return {...shape,x_min:shape.x_min+dx,x_max:shape.x_max+dx,y_min:shape.y_min+dy,y_max:shape.y_max+dy};
  if(shape.type==='ellipse')return {...shape,cx:shape.cx+dx,cy:shape.cy+dy};
  return {...shape,vertices:shape.vertices.map(([x,y])=>[x+dx,y+dy])};
}

type Point = [number, number];
/** Handle positions are in transformed data space, just like persisted geometry. */
export function gateHandles(shape: Shape, rangeY: number): Point[] {
  switch (shape.type) {
    case 'quadrant': return [shape.center];
    case 'rectangle': return [[shape.x_min,shape.y_min],[shape.x_max,shape.y_min],
      [shape.x_max,shape.y_max],[shape.x_min,shape.y_max]];
    case 'range': return [[shape.min,rangeY],[shape.max,rangeY]];
    case 'polygon': return shape.vertices;
    case 'ellipse': {
      const c=Math.cos(shape.angle),s=Math.sin(shape.angle);
      return [[shape.cx+c*shape.rx,shape.cy+s*shape.rx],[shape.cx-s*shape.ry,shape.cy+c*shape.ry],
        [shape.cx-c*shape.rx,shape.cy-s*shape.rx],[shape.cx+s*shape.ry,shape.cy-c*shape.ry]];
    }
  }
}

export function resizeGate(shape:Shape, index:number, point:Point):Shape {
  const [x,y]=point;
  switch(shape.type){
    case 'quadrant': return index===0?{...shape,center:point}:tiltArm(shape,index-1,point);
    case 'range': {
      const fixed=index===0?shape.max:shape.min;
      return x===fixed?shape:{type:'range',min:Math.min(fixed,x),max:Math.max(fixed,x)};
    }
    case 'rectangle': {
      const [a,b]=gateHandles(shape,0)[(index+2)%4];
      return x===a||y===b?shape:{type:'rectangle',x_min:Math.min(a,x),x_max:Math.max(a,x),
        y_min:Math.min(b,y),y_max:Math.max(b,y)};
    }
    case 'polygon': return {...shape,vertices:shape.vertices.map((v,i)=>i===index?point:v)};
    case 'ellipse': {
      const dx=x-shape.cx,dy=y-shape.cy,c=Math.cos(shape.angle),s=Math.sin(shape.angle);
      const radius=Math.abs(index%2 ? -dx*s+dy*c : dx*c+dy*s);
      return radius===0?shape:{...shape,[index%2?'ry':'rx']:radius};
    }
  }
}
