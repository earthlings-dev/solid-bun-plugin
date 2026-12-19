import type { project } from './project'

/** Vary the cost of JSX lowering and the number of imports while keeping the same component count. */
function schedule(index: number, picker: string) {
  switch (index % 4) {
    case 0:
      return picker
    case 1:
      return `import {SeatPicker as Button} from './picker${index - 1}'
    export function SeatPicker(props:{title?:string}){
      return <article data-room={${index}}><header>{props.title ?? "Main stage"}</header><Button/></article>
    }`
    case 2:
      return `import {createSignal,Show} from 'solid-js'
    import {SeatPicker as Event} from './picker${index - 1}'
    export function SeatPicker(){
      const [open,toggle]=createSignal(true)
      return <section><button aria-expanded={open()} onClick={()=>toggle(v=>!v)}>Room ${index}</button>
        <Show when={open()} fallback={<span>Closed</span>}><Event title="Matinee"/></Show>
      </section>
    }`
    default:
      return `import {For} from 'solid-js'
    import {SeatPicker as Room} from './picker${index - 1}'
    export function SeatPicker(){
      return <main><h1>Schedule ${index}</h1>
        <For each={["Friday","Saturday","Sunday"]}>{day=><article><h2>{day}</h2><Room/></article>}</For>
      </main>
    }`
  }
}

/** The benchmarks and native parity tests use the same physical imports. */
export async function writeSchedule(app: Awaited<ReturnType<typeof project>>, size: number, mixed: boolean) {
  const source = await Bun.file(app.path('src/SeatPicker.tsx')).text()
  const imports: string[] = []
  for (let i = 0; i < size; i++) {
    await app.write(`src/picker${i}.tsx`, mixed ? schedule(i, source) : source)
    imports.push(`export {SeatPicker as Picker${i}} from './picker${i}'`)
  }
  await app.write('src/all.ts', imports.join('\n'))
  return source
}
