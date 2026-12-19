//! Bun's parser threads compile Solid components and report each build's inputs.
use std::path::Path;
use std::path::PathBuf;
use std::sync::OnceLock;
use std::sync::mpsc::Sender;

use napi::bindgen_prelude::External;
use napi_derive::napi;
use solidjs_compiler::CompileOptions;
use solidjs_compiler::Generate;
use solidjs_compiler::SourceNames;

/// Pass the original bytes and the compiler's references back to the JavaScript thread.
pub mod coordination;

/// Bun looks up the name and the parser callback in the shared library by symbol.
mod registration {
  use bun_native_plugin::define_bun_plugin;
  use napi_derive::napi;

  define_bun_plugin!("solid");
}

/// Each build keeps a separate, immutable selection on Bun's plugin handle.
///
/// Parser threads share the settings for a build. A handle that borrows thread-local
/// storage would make this contract unsound.
///
/// ```
/// use solid_bun_native::Renderer;
/// use solid_bun_native::Settings;
/// use solid_bun_native::configure;
///
/// fn shared_by_parsers(_: &(impl Send + Sync)) {}
/// let build = configure(vec!["src".into()], ".".into(), Renderer::Dom, true, false);
/// let settings: &Settings = build.as_ref();
/// shared_by_parsers(settings);
/// ```
#[derive(Clone, Debug)]
pub struct Settings {
  /// Physical directories selected by the JavaScript factory.
  roots:   Vec<PathBuf>,
  /// Project directory for portable source names.
  cwd:     PathBuf,
  /// Common settings shared by the parser threads for this build.
  options: CompileOptions,
  /// The coordinator attaches one channel before Bun starts the parser threads.
  inputs:  OnceLock<Sender<coordination::Input>>,
}

/// The JavaScript plugin selects the renderer before registering the parser callback.
#[napi(string_enum = "lowercase")]
#[derive(Clone, Copy, Debug)]
pub enum Renderer {
  /// Generate browser DOM operations.
  Dom,
  /// Generate server HTML.
  Ssr,
}

/// Create the immutable settings object retained by Bun for one build.
#[allow(
  clippy::single_call_fn,
  reason = "JavaScript calls this entry through the generated Node-API wrapper."
)]
#[napi]
pub fn configure(roots: Vec<String>, cwd: String, generate: Renderer, hydratable: bool, dev: bool) -> External<Settings> {
  let renderer = match generate {
    Renderer::Dom => Generate::Dom,
    Renderer::Ssr => Generate::Ssr,
  };
  External::new(Settings {
    roots:   roots.into_iter().map(PathBuf::from).collect(),
    cwd:     cwd.into(),
    inputs:  OnceLock::new(),
    options: CompileOptions {
      generate: renderer,
      hydratable,
      dev,
      source_names: SourceNames::all(dev),
      lower_show: !dev,
      ..Default::default()
    },
  })
}

/// Exclude dependencies both before and after resolving symlinks.
fn dependency(path: &Path) -> bool {
  path.components().any(|part| part.as_os_str() == "node_modules")
}

/// Bun exports the parser symbol through its native ABI.
mod parser {
  use std::borrow::Cow;
  use std::path::Path;

  use bun_native_plugin::Result;
  use bun_native_plugin::bun;
  use bun_native_plugin::sys::BunLoader;
  use napi::bindgen_prelude::External;
  use solidjs_compiler::CompileError;
  use solidjs_compiler::CompileOptions;
  use solidjs_compiler::Generate;
  use solidjs_compiler::TransformDirectivesOptions;
  use solidjs_compiler::compile;
  use solidjs_compiler::transform_directives;

  use super::Settings;
  use super::coordination::Input;
  use super::coordination::Reference;
  use super::dependency;

  #[bun]
  pub fn solid_compile(handle: &mut bun_native_plugin::OnBeforeParse) -> Result<()> {
    #[allow(
      unsafe_code,
      reason = "Bun passes the build's Node-API external as an opaque pointer."
    )]
    // SAFETY: The factory passes the External created by configure. Bun retains it until the
    // build finishes. The callback borrows the checked settings immutably for this call only.
    let settings = unsafe { handle.external(External::<Settings>::inner_from_raw)? }
      .ok_or_else(|| CompileError::configuration("Missing Solid compiler settings"))?;

    let name = handle.path()?;
    let requested = Path::new(name.as_ref());
    if skip_request(requested, handle.output_loader()) {
      return Ok(());
    }
    let path = requested.canonicalize()?;
    let Some(root) = settings.roots.iter().find(|root| path.starts_with(root)) else {
      return Ok(());
    };
    if dependency(&path) {
      return Ok(());
    }

    let (code, loader) = compile_component(settings, &path, root, handle.input_source_code()?)?;
    handle.set_output_source_code(code, loader);
    Ok(())
  }

  /// Leave dependencies and non-JSX imports to Bun before resolving the path or reading the file.
  #[allow(
    clippy::single_call_fn,
    reason = "The parser must decide which imports to skip before it touches the filesystem."
  )]
  fn skip_request(requested: &Path, loader: BunLoader) -> bool {
    dependency(requested) || !matches!(loader, BunLoader::BUN_LOADER_JSX | BunLoader::BUN_LOADER_TSX)
  }

  /// Both renderers hash the same project-relative filename for each server function.
  #[allow(
    clippy::single_call_fn,
    reason = "Keep the wire ID and renderer settings explicit at the Solid compiler boundary."
  )]
  fn directive_options(filename: &str, generate: Generate) -> TransformDirectivesOptions {
    let mode = if generate == Generate::Ssr { "server" } else { "client" };
    TransformDirectivesOptions {
      filename: Some(filename.to_owned()),
      root: Some(".".into()),
      mode: Some(mode.into()),
      ..Default::default()
    }
  }

  /// Compile the selected file and report the original source only after both passes succeed.
  #[allow(
    clippy::single_call_fn,
    reason = "Keep both compiler passes independent of Bun's raw parser handle."
  )]
  fn compile_component(settings: &Settings, path: &Path, root: &Path, source: Cow<'_, str>) -> Result<(String, BunLoader)> {
    let base = if path.starts_with(&settings.cwd) {
      settings.cwd.as_path()
    } else {
      root.parent().unwrap_or(root)
    };
    let filename = path.strip_prefix(base)?.to_string_lossy().replace('\\', "/");
    let directives = if source.contains("use server") || source.contains('\\') {
      let options = directive_options(&filename, settings.options.generate);
      let transformed = transform_directives(source.as_ref().to_owned(), Some(options))?;
      transformed.valid.then_some(transformed)
    } else {
      None
    };
    let coordinator = settings.inputs.get();
    if directives.is_some() && coordinator.is_none() {
      return Err(CompileError::configuration("Use buildServerFunctions() for server directives").into());
    }
    let component = directives
      .as_ref()
      .map_or_else(|| source.as_ref(), |module| module.code.as_str());
    let options = CompileOptions {
      filename: Some(filename),
      ..settings.options.clone()
    };
    let result = compile(component, &options)?;
    if let Some(sender) = coordinator {
      let functions = directives.map(|module| {
        module
          .functions
          .into_iter()
          .map(|function| Reference {
            id:      function.id,
            name:    function.name,
            exports: function.exports,
          })
          .collect()
      });
      sender
        .send(Input {
          path: path.to_string_lossy().into_owned(),
          source: source.into_owned(),
          functions,
        })
        .map_err(|error| CompileError::configuration(format!("The build stopped collecting Solid inputs. {error}")))?;
    }
    let loader = if path.extension().is_some_and(|ext| ext == "tsx") {
      BunLoader::BUN_LOADER_TS
    } else {
      BunLoader::BUN_LOADER_JS
    };
    Ok((result.code, loader))
  }

  #[cfg(test)]
  mod tests;
}

#[cfg(test)]
mod tests {
  use std::error::Error;
  use std::path::Path;

  use solidjs_compiler::Generate;
  use solidjs_compiler::SourceNames;

  use super::Renderer;
  use super::Settings;
  use super::configure;
  use super::coordination::Input;
  use super::coordination::capture;
  use super::coordination::inputs;
  use super::dependency;

  #[test]
  fn each_build_reports_its_own_source_exactly_once() -> Result<(), Box<dyn Error>> {
    let browser = configure(Vec::new(), ".".into(), Renderer::Dom, true, false);
    let server = configure(Vec::new(), ".".into(), Renderer::Ssr, true, false);
    let client = capture(&browser)?;
    let other = capture(&server)?;
    if capture(&browser).is_ok() {
      return Err("a second channel replaced the first".into());
    }
    browser.inputs.get().ok_or("missing sender")?.send(Input {
      path:      "view.tsx".into(),
      source:    "<button/>".into(),
      functions: None,
    })?;
    if !inputs(&other).is_empty()
      || !matches!(inputs(&client).as_slice(), [file] if file.source == "<button/>")
      || !inputs(&client).is_empty()
    {
      return Err("the coordinator lost, duplicated, or shared a component".into());
    }
    Ok(())
  }

  #[test]
  fn simultaneous_builds_keep_their_renderer_and_source_names() -> Result<(), Box<Settings>> {
    let browser = configure(vec!["app/pages".into()], "app".into(), Renderer::Dom, false, true);
    let server = configure(vec!["lib".into()], "lib".into(), Renderer::Ssr, true, false);
    for (settings, renderer, root, cwd, hydratable, development) in [
      (browser.as_ref(), Generate::Dom, "app/pages", "app", false, true),
      (server.as_ref(), Generate::Ssr, "lib", "lib", true, false),
    ] {
      let options = &settings.options;
      if options.generate != renderer
        || options.hydratable != hydratable
        || options.dev != development
        || options.source_names != SourceNames::all(development)
        || options.lower_show == development
        || settings.roots.as_slice() != [Path::new(root)]
        || settings.cwd != Path::new(cwd)
      {
        return Err(Box::new(settings.clone()));
      }
    }
    Ok(())
  }

  #[test]
  fn only_a_complete_node_modules_segment_marks_a_dependency() -> Result<(), &'static str> {
    for (path, expected) in [
      ("app/node_modules/ui/View.tsx", true),
      ("node_modules/@scope/ui/View.tsx", true),
      ("app/node_modules_backup/View.tsx", false),
      ("app/node_modules.tsx", false),
    ] {
      if dependency(Path::new(path)) != expected {
        return Err(path);
      }
    }
    Ok(())
  }
}
