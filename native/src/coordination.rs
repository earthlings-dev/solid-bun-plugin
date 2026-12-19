//! Each parser sends its input once. Only the JavaScript thread receives the batch.
use std::sync::mpsc::Receiver;
use std::sync::mpsc::channel;

use napi::Error;
use napi::Result;
use napi::bindgen_prelude::External;
use napi_derive::napi;

use super::Settings;

/// The coordinator verifies these fields against the other renderer's output.
#[napi(object, object_from_js = false)]
#[derive(Debug)]
pub struct Reference {
  /// Stable wire identity from Solid.
  pub id:      String,
  /// Binding name in the declaring module.
  pub name:    String,
  /// Module exports for this reference.
  pub exports: Vec<String>,
}

/// Record the source Bun supplied to the parser before any directive or JSX transform.
#[napi(object, object_from_js = false)]
#[derive(Debug)]
pub struct Input {
  /// Canonical file path for the build's selection table.
  pub path:      String,
  /// Original source for the shared input check.
  pub source:    String,
  /// Only directive modules supply a list of registrations.
  pub functions: Option<Vec<Reference>>,
}

/// Attach the coordinator before the first parser runs.
///
/// # Errors
/// A second coordinator cannot reuse the settings of an active build.
#[allow(
  clippy::single_call_fn,
  reason = "The JavaScript coordinator attaches the channel through Node-API."
)]
#[napi]
pub fn capture(settings: &External<Settings>) -> Result<External<Receiver<Input>>> {
  let (sender, receiver) = channel();
  if settings.inputs.set(sender).is_err() {
    return Err(Error::from_reason("This build already has a coordinator"));
  }
  Ok(External::new(receiver))
}

/// Bun calls the build's end hook after all parser threads have finished.
#[allow(
  clippy::single_call_fn,
  reason = "The JavaScript end hook reads the batch through Node-API."
)]
#[napi]
#[must_use]
pub fn inputs(receiver: &External<Receiver<Input>>) -> Vec<Input> {
  receiver.try_iter().collect()
}
