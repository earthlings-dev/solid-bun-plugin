import type { JSX } from '@solidjs/web'

export default function Layout(props: { children: JSX.Element }) {
  return (
    <article>
      <h1>Box office</h1>
      {props.children}
    </article>
  )
}
