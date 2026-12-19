//! Exercise the same parser decisions as Bun without constructing an FFI handle.
use std::borrow::Cow;
use std::error::Error;
use std::path::Path;

use bun_native_plugin::sys::BunLoader;
use napi::bindgen_prelude::External;
use solidjs_compiler::CompileError;
use solidjs_compiler::CompileErrorKind;
use solidjs_compiler::Generate;

use super::compile_component;
use super::directive_options;
use super::skip_request;
use crate::Renderer;
use crate::Settings;
use crate::configure;
use crate::coordination::capture;
use crate::coordination::inputs;

/// The test project keeps local components and server functions in the same directory.
const ROOT: &str = "app/src";

/// Both renderers import this module from the selected root.
const ACTIONS: &str = "app/src/actions.tsx";

/// This export needs a proxy in the browser and a registration on the server.
const BOOK: &str = "'use server'; export async function book() { return 1 }";

/// The build can run inside the project or in a sibling directory.
fn project(renderer: Renderer, cwd: &str) -> External<Settings> {
  configure(vec![ROOT.into()], cwd.into(), renderer, true, false)
}

#[test]
fn only_local_jsx_and_tsx_requests_reach_the_compiler() -> Result<(), &'static str> {
  for (path, loader, skipped) in [
    ("src/View.jsx", BunLoader::BUN_LOADER_JSX, false),
    ("src/View.tsx", BunLoader::BUN_LOADER_TSX, false),
    ("src/View.jsx", BunLoader::BUN_LOADER_TEXT, true),
    ("node_modules/ui/View.tsx", BunLoader::BUN_LOADER_TSX, true),
  ] {
    if skip_request(Path::new(path), loader) != skipped {
      return Err(path);
    }
  }
  Ok(())
}

/// Compile a file under the test project's source root.
fn compile(settings: &Settings, path: &str, source: &str) -> bun_native_plugin::Result<(String, BunLoader)> {
  compile_component(settings, Path::new(path), Path::new(ROOT), Cow::Borrowed(source))
}

/// Bun still needs to strip TypeScript after Solid has compiled JSX.
fn compile_tsx(settings: &Settings, path: &str, source: &str) -> Result<(), Box<dyn Error>> {
  let script = compile(settings, path, source)?;
  if script.1 != BunLoader::BUN_LOADER_TS {
    return Err("expected the TypeScript loader for a compiled TSX file".into());
  }
  Ok(())
}

/// Propagate unrelated errors so they cannot satisfy an expected compiler failure.
fn rejects(result: bun_native_plugin::Result<(String, BunLoader)>, expected: CompileErrorKind) -> Result<(), Box<dyn Error>> {
  let Err(cause) = result else {
    return Err("Solid unexpectedly accepted the component".into());
  };
  let error = cause.downcast::<CompileError>()?;
  if error.kind() != expected {
    return Err(error.into());
  }
  Ok(())
}

#[test]
fn the_extension_selects_both_the_input_syntax_and_the_output_loader() -> Result<(), Box<dyn Error>> {
  let settings = project(Renderer::Dom, "app");
  let typed = "export const View = (name: string) => <p>{name}</p>";
  let plain = "export const View = name => <p>{name}</p>";
  compile_tsx(&settings, "app/src/View.tsx", typed)?;
  let jsx = compile(&settings, "app/src/View.jsx", plain)?;
  if jsx.1 != BunLoader::BUN_LOADER_JS {
    return Err("expected the JavaScript loader for a compiled JSX file".into());
  }
  rejects(compile(&settings, "app/src/View.jsx", typed), CompileErrorKind::Parse)
}

#[test]
fn standalone_builds_reject_literal_and_escaped_directives_but_accept_ordinary_strings() -> Result<(), Box<dyn Error>> {
  let settings = project(Renderer::Dom, "app");
  for source in [BOOK, "export async function book() { 'use\\x20server'; return 1 }"] {
    rejects(compile(&settings, ACTIONS, source), CompileErrorKind::Configuration)?;
  }
  compile_tsx(&settings, ACTIONS, "export const label = 'use server'")
}

#[test]
fn both_renderers_give_solid_an_explicit_root_for_portable_filenames() -> Result<(), &'static str> {
  for (generate, mode) in [(Generate::Dom, "client"), (Generate::Ssr, "server")] {
    let options = directive_options("src/actions.tsx", generate);
    if options.root.as_deref() != Some(".")
      || options.filename.as_deref() != Some("src/actions.tsx")
      || options.mode.as_deref() != Some(mode)
    {
      return Err(mode);
    }
  }
  Ok(())
}

/// Read the wire ID after checking which module and export the coordinator received.
fn booking_id(settings: &External<Settings>, path: &str) -> Result<String, Box<dyn Error>> {
  let receiver = capture(settings)?;
  compile_tsx(settings, path, BOOK)?;
  let Ok([file]) = <[_; 1]>::try_from(inputs(&receiver)) else {
    return Err("expected exactly one directive module".into());
  };
  if file.path != path || file.source != BOOK {
    return Err("the directive pass lost the original TSX input".into());
  }
  let functions = file.functions.ok_or("the module had no server directive")?;
  let Ok([reference]) = <[_; 1]>::try_from(functions) else {
    return Err("expected one server function".into());
  };
  if reference.name != "book" || reference.exports != ["book"] || reference.id.is_empty() {
    return Err("the coordinator received the wrong server export".into());
  }
  Ok(reference.id)
}

#[test]
fn wire_ids_distinguish_modules_and_agree_across_renderers() -> Result<(), Box<dyn Error>> {
  let client = booking_id(&project(Renderer::Dom, "app"), ACTIONS)?;
  if client != booking_id(&project(Renderer::Ssr, "app"), ACTIONS)? {
    return Err("the browser and server disagree on the wire ID".into());
  }
  if client != booking_id(&project(Renderer::Ssr, "sibling"), ACTIONS)? {
    return Err("the wire ID changed when the source root was outside the project".into());
  }
  if client == booking_id(&project(Renderer::Dom, "app"), "app/src/other/actions.tsx")? {
    return Err("two modules registered the same wire ID".into());
  }
  Ok(())
}

#[test]
fn only_the_server_compiles_jsx_inside_a_server_function() -> Result<(), Box<dyn Error>> {
  // Browsers rearrange nested buttons. Solid rejects this markup if it reaches the JSX pass.
  let source = "'use server'; export async function book() { return <button><button /></button> }";
  let browser = project(Renderer::Dom, "app");
  let server = project(Renderer::Ssr, "app");
  let client = capture(&browser)?;
  let registrations = capture(&server)?;
  compile_tsx(&browser, ACTIONS, source)?;
  rejects(compile(&server, ACTIONS, source), CompileErrorKind::Transform)?;
  if inputs(&client).len() != 1 || !inputs(&registrations).is_empty() {
    return Err("only a successful compile should report an input".into());
  }
  Ok(())
}
