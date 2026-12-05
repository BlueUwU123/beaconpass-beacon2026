use cosmwasm_schema::{cw_serde, QueryResponses};
use cosmwasm_std::{Binary, Uint128};

#[allow(unused_imports)] // used by #[returns] for schema generation
use crate::state::{Config, Event, Series, Ticket};

#[cw_serde]
pub struct InstantiateMsg {
    /// Defaults to "umec".
    pub denom: Option<String>,
}

#[cw_serde]
pub enum ExecuteMsg {
    /// Create an event. Any attached `denom` funds become the attendance reward pool.
    CreateEvent {
        title: String,
        venue: String,
        starts_at: u64,
        ends_at: u64,
        capacity: u32,
        ticket_price: Uint128,
        checkin_pubkey: Binary,
        reward_per_attendee: Uint128,
        /// Require this ME ID KYC level (checked on-chain via x/did). None/0 = open to anyone.
        min_kyc_level: Option<u8>,
        /// Strict mode: attendees must link to the door device on the same network first.
        require_link: Option<bool>,
    },
    /// Buy (or register for, if free) a ticket. Attach exactly `ticket_price`.
    BuyTicket { event_id: u64 },
    /// Refund before the event starts, or any time after the organizer cancels.
    RefundTicket { event_id: u64 },
    /// Self check-in with the rotating code shown at the door.
    /// `signature` = 64-byte compact secp256k1 sig over sha256(checkin_payload).
    CheckIn {
        event_id: u64,
        window: u64,
        signature: Binary,
    },
    /// Strict-mode check-in. The door device, after a LAN link with this phone, signs
    /// sha256("beaconpass-link:{contract}:{event_id}:{window}:{attendee}") for the sender only.
    CheckInLinked {
        event_id: u64,
        window: u64,
        signature: Binary,
    },
    /// Organizer scans the attendee's QR and checks them in directly.
    StaffCheckIn { event_id: u64, attendee: String },
    /// Add more MEC to the reward pool (anyone, e.g. sponsors).
    TopUpRewards { event_id: u64 },
    /// Create a series; attached funds are the bonus pool.
    CreateSeries {
        title: String,
        threshold: u32,
        bonus: Uint128,
        closes_at: u64,
        /// The organizer's own events to include right away (one signature instead of many).
        event_ids: Option<Vec<u64>>,
    },
    /// Add one of the organizer's own events to the series (max 50 events).
    AddToSeries { series_id: u64, event_id: u64 },
    /// Attendee claims the bonus after checking in to `threshold` events of the series.
    ClaimSeriesBonus { series_id: u64 },
    /// After `closes_at`, the organizer withdraws the unclaimed pool.
    CloseSeries { series_id: u64 },
    /// Organizer cancels: reward pool returned, ticket holders can refund.
    CancelEvent { event_id: u64 },
    /// After the event ends: organizer receives escrowed ticket revenue + leftover rewards.
    Settle { event_id: u64 },
}

#[cw_serde]
#[derive(QueryResponses)]
pub enum QueryMsg {
    #[returns(Config)]
    Config {},
    #[returns(Event)]
    Event { event_id: u64 },
    #[returns(EventsResponse)]
    Events {
        start_after: Option<u64>,
        limit: Option<u32>,
    },
    #[returns(TicketResponse)]
    Ticket { event_id: u64, attendee: String },
    #[returns(BadgesResponse)]
    Badges {
        owner: String,
        start_after: Option<u64>,
        limit: Option<u32>,
    },
    /// All ticket holders of an event (organizer dashboard / sponsor report).
    #[returns(AttendeesResponse)]
    Attendees {
        event_id: u64,
        start_after: Option<String>,
        limit: Option<u32>,
    },
    #[returns(Series)]
    Series { series_id: u64 },
    #[returns(SeriesListResponse)]
    SeriesList {
        start_after: Option<u64>,
        limit: Option<u32>,
    },
    #[returns(SeriesProgressResponse)]
    SeriesProgress { series_id: u64, address: String },
    /// Diagnostics: raw x/did answer as seen by the contract.
    #[returns(String)]
    DidDebug { address: String },
    /// ME ID KYC level of an address as seen by the contract (0 = no ME ID).
    #[returns(u8)]
    KycLevel { address: String },
    /// The string the door signs for a strict-mode (linked) check-in of `attendee`.
    #[returns(String)]
    LinkedPayload {
        event_id: u64,
        window: u64,
        attendee: String,
    },
    /// The exact string the door device must sign (sha256 is applied before signing).
    #[returns(String)]
    CheckinPayload { event_id: u64, window: u64 },
}

#[cw_serde]
pub struct EventsResponse {
    pub events: Vec<Event>,
}

#[cw_serde]
pub struct TicketResponse {
    pub ticket: Option<Ticket>,
}

#[cw_serde]
pub struct Attendee {
    pub address: String,
    pub ticket: Ticket,
}

#[cw_serde]
pub struct AttendeesResponse {
    pub attendees: Vec<Attendee>,
}

#[cw_serde]
pub struct SeriesListResponse {
    pub series: Vec<Series>,
}

#[cw_serde]
pub struct SeriesProgressResponse {
    pub attended: u32,
    pub threshold: u32,
    pub claimed: bool,
}

#[cw_serde]
pub struct Badge {
    pub event_id: u64,
    pub title: String,
    pub checked_in_at: u64,
}

#[cw_serde]
pub struct BadgesResponse {
    pub badges: Vec<Badge>,
}
