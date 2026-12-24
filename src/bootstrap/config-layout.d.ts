export const defaultRoot: string
export function configRoot(cwd?:string):string
export const sections:string[]
export const sources:Record<string,string[]>
export function mergeConfig(...layers:any[]):Record<string,any>
export function readObject(file:string,strict?:boolean):Record<string,any>
export function logical(name:string,get:(name:string)=>any):any
export function writeObject(file:string,data:any):void
export function splitLegacy(name:string,value:any):Record<string,any>
export function assertMigrated(root?:string):void
