//! Bun runs the Solid compiler on parser threads for ordinary component builds.
use bun_native_plugin::{
    anyhow::{anyhow, bail},
    bun, define_bun_plugin,
    sys::BunLoader,
    Result,
};
use napi::bindgen_prelude::External;
use napi_derive::napi;
use solidjs_compiler::{
    compile, transform_directives, CompileOptions, Generate, SourceNames,
    TransformDirectivesOptions,
};
use std::path::{Path, PathBuf};

define_bun_plugin!("solid");

/// Each build keeps a separate, immutable selection on Bun's plugin handle.
pub struct Settings {
    roots: Vec<PathBuf>,
    cwd: PathBuf,
    options: CompileOptions,
}

#[napi]
pub fn configure(
    roots: Vec<String>,
    cwd: String,
    server: bool,
    hydratable: bool,
    dev: bool,
) -> External<Settings> {
    External::new(Settings {
        roots: roots.into_iter().map(PathBuf::from).collect(),
        cwd: cwd.into(),
        options: CompileOptions {
            generate: if server { Generate::Ssr } else { Generate::Dom },
            hydratable,
            dev,
            source_names: SourceNames::all(dev),
            lower_show: !dev,
            ..Default::default()
        },
    })
}

fn dependency(path: &Path) -> bool {
    path.components()
        .any(|part| part.as_os_str() == "node_modules")
}

#[bun]
pub fn solid_compile(handle: &mut bun_native_plugin::OnBeforeParse) -> Result<()> {
    // SAFETY: Bun retains the External created by configure for this build.
    // The N-API conversion checks the type, and parser threads only borrow immutable data.
    let settings = unsafe { handle.external(External::<Settings>::inner_from_raw)? }
        .ok_or_else(|| anyhow!("Missing Solid compiler settings"))?;
    let path = PathBuf::from(handle.path()?.as_ref());
    if dependency(&path)
        || !matches!(
            handle.output_loader(),
            BunLoader::BUN_LOADER_JSX | BunLoader::BUN_LOADER_TSX
        )
    {
        return Ok(());
    }
    let path = path
        .canonicalize()
        .map_err(|error| anyhow!("Cannot resolve Solid source. {error}"))?;
    let Some(root) = settings.roots.iter().find(|root| path.starts_with(root)) else {
        return Ok(());
    };
    if dependency(&path) {
        return Ok(());
    }
    let filename = path
        .strip_prefix(&settings.cwd)
        .or_else(|_| path.strip_prefix(root))?
        .to_string_lossy()
        .replace('\\', "/");
    let source = handle.input_source_code()?;
    if source.contains("use server") || source.contains('\\') {
        let options = TransformDirectivesOptions {
            filename: Some(filename.clone()),
            mode: Some(
                if settings.options.generate == Generate::Ssr {
                    "server"
                } else {
                    "client"
                }
                .into(),
            ),
            ..Default::default()
        };
        if transform_directives(source.to_string(), Some(options))
            .map_err(|e| anyhow!("{e}"))?
            .valid
        {
            bail!("Use buildServerFunctions() for server directives");
        }
    }
    let options = CompileOptions {
        filename: Some(filename),
        ..settings.options.clone()
    };
    let result = compile(&source, &options)?;
    let loader = if path.extension().is_some_and(|ext| ext == "tsx") {
        BunLoader::BUN_LOADER_TS
    } else {
        BunLoader::BUN_LOADER_JS
    };
    handle.set_output_source_code(result.code, loader);
    Ok(())
}
