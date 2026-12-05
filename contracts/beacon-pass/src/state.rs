use cosmwasm_schema::cw_serde;
use cosmwasm_std::{Addr, Binary, Uint128};
use cw_storage_plus::{Item, Map};

#[cw_serde]
pub struct Config {
    pub admin: Addr,
    /// Native denom used for tickets and rewards (testnet/mainnet: "umec").
    pub denom: String,
    pub next_event_id: u64,
}

#[cw_serde]
pub enum EventStatus {
    Open,
    Cancelled,
    Settled,
}

#[cw_serde]
pub struct Event {
    pub id: u64,
    pub organizer: Addr,
    pub title: String,
    pub venue: String,
    /// Unix seconds.
    pub starts_at: u64,
    pub ends_at: u64,
    pub capacity: u32,
    pub ticket_price: Uint128,
    /// 33-byte compressed secp256k1 pubkey held by the door device.
    pub checkin_pubkey: Binary,
    pub reward_per_attendee: Uint128,
    pub reward_pool: Uint128,
    pub sold: u32,
    pub attended: u32,
    /// Ticket money held in escrow until settle (or refunded).
    pub escrow: Uint128,
    pub status: EventStatus,
    /// Minimum ME ID KYC level (ME Hub x/did) required to get a ticket. 0 = anyone.
    #[serde(default)]
    pub min_kyc_level: u8,
    /// Strict mode: only `check_in_linked` (door signs a code bound to the attendee after an
    /// on-site LAN link) and staff check-in are accepted; the shared rotating QR is refused.
    #[serde(default)]
    pub require_link: bool,
}

#[cw_serde]
pub struct Ticket {
    pub paid: Uint128,
    pub bought_at: u64,
    pub checked_in_at: Option<u64>,
    pub reward_paid: Uint128,
}

/// A semester-style series: attend `threshold` of its events, claim `bonus` MEC once.
#[cw_serde]
pub struct Series {
    pub id: u64,
    pub organizer: Addr,
    pub title: String,
    pub event_ids: Vec<u64>,
    pub threshold: u32,
    pub bonus: Uint128,
    pub pool: Uint128,
    /// After this time the organizer may withdraw what is left in the pool.
    pub closes_at: u64,
    pub claimed: u32,
}

pub const CONFIG: Item<Config> = Item::new("config");
pub const SERIES: Map<u64, Series> = Map::new("series");
pub const NEXT_SERIES_ID: Item<u64> = Item::new("next_series_id");
/// (series_id, attendee) -> claimed_at
pub const SERIES_CLAIMS: Map<(u64, &Addr), u64> = Map::new("series_claims");
pub const EVENTS: Map<u64, Event> = Map::new("events");
/// (event_id, attendee) -> ticket
pub const TICKETS: Map<(u64, &Addr), Ticket> = Map::new("tickets");
/// (attendee, event_id) -> checked_in_at. Acts as a soulbound attendance badge.
pub const BADGES: Map<(&Addr, u64), u64> = Map::new("badges");
