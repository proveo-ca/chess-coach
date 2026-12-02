// SPEC: _spec/ml-runtime-architecture.puml
pub const FEATURES: usize = 2660;
pub const STATE_FEATURES: usize = 2068;
pub const HIDDEN_UNITS: usize = 32;
pub const MAX_CANDIDATES: usize = 512;
/// v2 action space: one injected teacher-plan row may join the enumerated candidates.
pub const MAX_INFERENCE_ROWS: usize = MAX_CANDIDATES + 1;
pub const MAX_ABS_VALUE: f64 = 1_000_000.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BatchError {
    Shape,
    NonFinite,
    OutOfRange,
}

#[derive(Clone, Debug, PartialEq)]
pub struct FeatureBatch {
    values: Vec<f64>,
    rows: usize,
}

impl FeatureBatch {
    pub fn new(mut values: Vec<f64>, rows: usize) -> Result<Self, BatchError> {
        if !(1..=MAX_INFERENCE_ROWS).contains(&rows) || values.len() != rows * FEATURES {
            return Err(BatchError::Shape);
        }
        for value in &mut values {
            if !value.is_finite() {
                return Err(BatchError::NonFinite);
            }
            if value.abs() > MAX_ABS_VALUE {
                return Err(BatchError::OutOfRange);
            }
            if *value == 0.0 {
                *value = 0.0;
            }
        }
        Ok(Self { values, rows })
    }

    pub fn rows(&self) -> usize {
        self.rows
    }

    pub fn values(&self) -> &[f64] {
        &self.values
    }
}
