/** Hold each page until its own release request or until Solid disposes the render. */
export const streamingServer = `
    import {getRequestEvent,httpHeader,httpStatus} from '@solidjs/web'
    import {createMemo,onCleanup,Loading} from 'solid-js'
    const gates=new Map()
    const disposed=new Set()
    export default {
      api(request){
        const url=new URL(request.url)
        if(url.pathname==='/api/memory')return Response.json(process.memoryUsage().rss)
        const id=url.searchParams.get('id')
        if(request.method==='POST')gates.get(id)?.resolve()
        return Response.json(disposed.has(id))
      },
      render(){
        const path=new URL(getRequestEvent().request.url).pathname.slice(1)
        if(path==='redirect'){httpStatus(307);httpHeader('Location','/other');return <div/>}
        httpHeader('X-Page',path)
        const gate=Promise.withResolvers()
        disposed.delete(path)
        gates.set(path,gate)
        onCleanup(()=>{disposed.add(path);gates.delete(path);gate.resolve()})
        const data=createMemo(async()=>{
          await gate.promise
          const event = getRequestEvent()
          if(path==='late')event.response.headers.set('Location','/other')
          return 'released-'+new URL(event.request.url).pathname.slice(1)
        })
        return <><h1>Shell</h1><Loading fallback={<span>Waiting</span>}><p>{data()}</p></Loading></>
      }
    }`
