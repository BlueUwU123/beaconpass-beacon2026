use cosmwasm_std::{StdError, Uint128};
use thiserror::Error;

#[derive(Error, Debug, PartialEq)]
pub enum ContractError {
    #[error("{0}")]
    Std(#[from] StdError),

    #[error("unauthorized")]
    Unauthorized {},

    #[error("invalid event: {reason}")]
    InvalidEvent { reason: String },

    #[error("event {id} not found")]
    EventNotFound { id: u64 },

    #[error("event is not open")]
    EventNotOpen {},

    #[error("event is sold out")]
    SoldOut {},

    #[error("ticket sales are closed")]
    SalesClosed {},

    #[error("already holds a ticket")]
    AlreadyHasTicket {},

    #[error("no ticket for this event")]
    NoTicket {},

    #[error("already checked in")]
    AlreadyCheckedIn {},

    #[error("check-in window is not open")]
    CheckInClosed {},

    #[error("check-in code expired, please rescan")]
    CodeExpired {},

    #[error("invalid check-in signature")]
    InvalidSignature {},

    #[error("this action does not accept funds")]
    UnexpectedFunds {},

    #[error("series {id} not found")]
    SeriesNotFound { id: u64 },

    #[error("attended {attended} of {threshold} required events")]
    SeriesNotComplete { attended: u32, threshold: u32 },

    #[error("series bonus already claimed")]
    AlreadyClaimed {},

    #[error("series bonus pool is empty")]
    PoolEmpty {},

    #[error("series is still running")]
    SeriesOpen {},

    #[error("this event requires an on-site link with the door device")]
    LinkRequired {},

    #[error("refund not allowed")]
    RefundNotAllowed {},

    #[error("event has not ended yet")]
    NotEnded {},

    #[error("ME ID verification required: KYC level {required}+ (yours: {actual})")]
    KycRequired { required: u8, actual: u8 },

    #[error("wrong payment: expected {expected}{denom}")]
    WrongPayment { expected: Uint128, denom: String },
}
