import shotium, { screenshot, screenshotTiles } from '@pixel.js/shotium'
const state=shotium.start({cacheDir:process.env.MIGAO_SHOTIUM_CACHE || null})
process.send?.({ready:state})
let stopping=false
async function stop(){if(stopping)return;stopping=true;await shotium.stop();process.disconnect?.();process.exitCode=0}
process.on('SIGTERM',()=>{void stop()})
process.on('message',async message=>{
 if(message.stop){await stop();return}
 if(stopping)return
 try {
  const result=message.multiPage
   ? await screenshotTiles(message.options).then(r=>({images:r.tiles.map(tile=>tile.image),stats:r.stats}))
   : await screenshot(message.options).then(r=>({image:r.image,stats:r.stats}))
  if(process.connected)process.send({id:message.id,result})
 }catch(error){if(process.connected)process.send({id:message.id,error:String(error.message)})}
})
