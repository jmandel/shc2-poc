#![no_std]
#![forbid(unsafe_code)]

pub mod api;
pub mod bundle;
pub mod dsp;
pub mod json;
pub mod model;
pub mod rc;
pub mod util;
pub mod wire;

pub use api::{decode, encode, Out};
pub use shc2_codec_kit;
pub use util::{Mem, Pod};
