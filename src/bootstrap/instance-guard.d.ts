import type {RuntimePaths} from './paths.js'
export function alive(file:string):boolean
export function acquireInstance(paths:RuntimePaths):()=>void
export function lockDirectory(dir:string):()=>void
export function readInstance(paths:RuntimePaths):{pid:number,mode:string,stamp:string}|null
