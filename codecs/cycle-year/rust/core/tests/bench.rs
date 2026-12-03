//! Profiling helper: `CY_CARD=<model.json> cargo test --release --test bench -- --nocapture`
use cycle_year_core::{decode, encode, Mem, Params, Pod};
struct Heap;
impl Mem for Heap {
    fn take<T: Pod>(&mut self, n: usize) -> Option<&'static mut [T]> {
        Some(Box::leak(vec![T::default(); n].into_boxed_slice()))
    }
    fn take_static<T: Pod>(n: usize) -> Option<&'static mut [T]> {
        Some(Box::leak(vec![T::default(); n].into_boxed_slice()))
    }
}
#[test]
fn bench() {
    let Ok(f) = std::env::var("CY_CARD") else { return };
    let model = std::fs::read(f).unwrap();
    let card = encode(&mut Heap, &model, Params::DEFAULT).data.to_vec();
    let n: usize = std::env::var("CY_N").ok().and_then(|x| x.parse().ok()).unwrap_or(20);
    let t = std::time::Instant::now();
    for _ in 0..n {
        let d = decode(&mut Heap, &card, Params::DEFAULT);
        assert_eq!(d.status, 0);
    }
    println!("decode {:?} per card", t.elapsed() / n as u32);
}
