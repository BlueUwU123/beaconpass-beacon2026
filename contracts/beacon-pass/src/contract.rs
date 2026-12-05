#[cfg(not(feature = "library"))]
use cosmwasm_std::entry_point;
use cosmwasm_std::{
    to_json_binary, Addr, BankMsg, Binary, Coin, Deps, DepsMut, Empty, Env, MessageInfo, Order,
    QueryRequest, Response, StdResult, Uint128,
};
use serde::Deserialize;
use cw2::set_contract_version;
use cw_storage_plus::Bound;
use sha2::{Digest, Sha256};

use crate::error::ContractError;
use crate::msg::{
    Attendee, AttendeesResponse, Badge, BadgesResponse, SeriesListResponse, SeriesProgressResponse, EventsResponse, ExecuteMsg, InstantiateMsg, QueryMsg, TicketResponse,
};
use crate::state::{
    Config, Event, EventStatus, Series, Ticket, BADGES, CONFIG, EVENTS, NEXT_SERIES_ID, SERIES,
    SERIES_CLAIMS, TICKETS,
};

const CONTRACT_NAME: &str = "crates.io:beacon-pass";
const CONTRACT_VERSION: &str = env!("CARGO_PKG_VERSION");

/// Door QR codes rotate every 30 seconds.
pub const WINDOW_SECONDS: u64 = 30;
/// Accept codes from this many windows back (scan + sign latency), and one ahead (clock skew).
const WINDOW_GRACE_PAST: u64 = 2;
const WINDOW_GRACE_FUTURE: u64 = 1;
/// Doors open one hour before the start time.
const EARLY_CHECKIN_SECONDS: u64 = 3600;
const MAX_TITLE: usize = 80;
const MAX_VENUE: usize = 120;
const DEFAULT_LIMIT: u32 = 20;
const MAX_LIMIT: u32 = 50;
const MAX_ATTENDEE_LIMIT: u32 = 200;

#[cfg_attr(not(feature = "library"), entry_point)]
pub fn instantiate(
    deps: DepsMut,
    _env: Env,
    info: MessageInfo,
    msg: InstantiateMsg,
) -> Result<Response, ContractError> {
    nonpayable(&info)?;
    set_contract_version(deps.storage, CONTRACT_NAME, CONTRACT_VERSION)?;
    let config = Config {
        admin: info.sender.clone(),
        denom: msg.denom.unwrap_or_else(|| "umec".to_string()),
        next_event_id: 1,
    };
    CONFIG.save(deps.storage, &config)?;
    Ok(Response::new()
        .add_attribute("action", "instantiate")
        .add_attribute("admin", info.sender)
        .add_attribute("denom", config.denom))
}

#[cfg_attr(not(feature = "library"), entry_point)]
pub fn execute(
    deps: DepsMut,
    env: Env,
    info: MessageInfo,
    msg: ExecuteMsg,
) -> Result<Response, ContractError> {
    match msg {
        ExecuteMsg::CreateEvent {
            title,
            venue,
            starts_at,
            ends_at,
            capacity,
            ticket_price,
            checkin_pubkey,
            reward_per_attendee,
            min_kyc_level,
            require_link,
        } => create_event(
            deps,
            env,
            info,
            title,
            venue,
            starts_at,
            ends_at,
            capacity,
            ticket_price,
            checkin_pubkey,
            reward_per_attendee,
            min_kyc_level.unwrap_or(0),
            require_link.unwrap_or(false),
        ),
        ExecuteMsg::BuyTicket { event_id } => buy_ticket(deps, env, info, event_id),
        ExecuteMsg::RefundTicket { event_id } => {
            nonpayable(&info)?;
            refund_ticket(deps, env, info, event_id)
        }
        ExecuteMsg::CheckIn {
            event_id,
            window,
            signature,
        } => {
            nonpayable(&info)?;
            self_check_in(deps, env, info, event_id, window, signature)
        }
        ExecuteMsg::CheckInLinked {
            event_id,
            window,
            signature,
        } => {
            nonpayable(&info)?;
            linked_check_in(deps, env, info, event_id, window, signature)
        }
        ExecuteMsg::StaffCheckIn { event_id, attendee } => {
            nonpayable(&info)?;
            staff_check_in(deps, env, info, event_id, attendee)
        }
        ExecuteMsg::TopUpRewards { event_id } => top_up(deps, info, event_id),
        ExecuteMsg::CreateSeries {
            title,
            threshold,
            bonus,
            closes_at,
            event_ids,
        } => create_series(
            deps,
            env,
            info,
            title,
            threshold,
            bonus,
            closes_at,
            event_ids.unwrap_or_default(),
        ),
        ExecuteMsg::AddToSeries {
            series_id,
            event_id,
        } => {
            nonpayable(&info)?;
            add_to_series(deps, info, series_id, event_id)
        }
        ExecuteMsg::ClaimSeriesBonus { series_id } => {
            nonpayable(&info)?;
            claim_series(deps, env, info, series_id)
        }
        ExecuteMsg::CloseSeries { series_id } => {
            nonpayable(&info)?;
            close_series(deps, env, info, series_id)
        }
        ExecuteMsg::CancelEvent { event_id } => {
            nonpayable(&info)?;
            cancel_event(deps, env, info, event_id)
        }
        ExecuteMsg::Settle { event_id } => {
            nonpayable(&info)?;
            settle(deps, env, info, event_id)
        }
    }
}

// ---------- helpers ----------

/// Amount of `denom` attached; rejects any other denom.
fn paid_amount(info: &MessageInfo, denom: &str) -> Result<Uint128, ContractError> {
    let mut total = Uint128::zero();
    for c in &info.funds {
        if c.denom != denom {
            return Err(ContractError::WrongPayment {
                expected: Uint128::zero(),
                denom: denom.to_string(),
            });
        }
        total += c.amount;
    }
    Ok(total)
}

/// Reject funds on entry points that do not take payment (they would otherwise be locked).
fn nonpayable(info: &MessageInfo) -> Result<(), ContractError> {
    if info.funds.iter().any(|c| !c.amount.is_zero()) {
        return Err(ContractError::UnexpectedFunds {});
    }
    Ok(())
}

fn send(to: &Addr, amount: Uint128, denom: &str) -> Option<BankMsg> {
    if amount.is_zero() {
        None
    } else {
        Some(BankMsg::Send {
            to_address: to.to_string(),
            amount: vec![Coin {
                denom: denom.to_string(),
                amount,
            }],
        })
    }
}

fn load_event(deps: Deps, id: u64) -> Result<Event, ContractError> {
    EVENTS
        .may_load(deps.storage, id)?
        .ok_or(ContractError::EventNotFound { id })
}

/// Whitelisted for contracts in me-hub app/keepers/wasm_me_query.go.
pub const DID_QUERY_PATH: &str = "/metaearth.did.Query/Did";

/// protobuf `metaearth.did.QueryDid { string address = 1; }`
pub fn encode_query_did(address: &str) -> Vec<u8> {
    let bytes = address.as_bytes();
    let mut out = vec![0x0a];
    let mut n = bytes.len();
    loop {
        let mut b = (n & 0x7f) as u8;
        n >>= 7;
        if n != 0 {
            b |= 0x80;
        }
        out.push(b);
        if n == 0 {
            break;
        }
    }
    out.extend_from_slice(bytes);
    out
}

#[derive(Deserialize)]
struct DidResponse {
    #[serde(default)]
    info: Option<DidInfo>,
}

#[derive(Deserialize)]
struct DidInfo {
    #[serde(default)]
    did: String,
    #[serde(default, rename = "kycLevel")]
    kyc_level: String,
    #[serde(default)]
    status: String,
}

fn parse_kyc_level(s: &str) -> u8 {
    match s {
        "KYC_LEVEL_ONE" => 1,
        "KYC_LEVEL_TWO" => 2,
        "KYC_LEVEL_THREE" => 3,
        "KYC_LEVEL_FOUR" => 4,
        "KYC_LEVEL_FIVE" => 5,
        other => other.trim().parse().unwrap_or(0),
    }
}

/// ME ID KYC level from ME Hub x/did; 0 when the address has no ME ID (the query errors).
/// Raw bytes of the x/did answer, or the querier's error text (used by `did_debug`).
pub fn raw_did(deps: Deps, address: &Addr) -> Result<Binary, String> {
    let req: QueryRequest<Empty> = QueryRequest::Stargate {
        path: DID_QUERY_PATH.to_string(),
        data: Binary::from(encode_query_did(address.as_str())),
    };
    let bin = cosmwasm_std::to_json_vec(&req).map_err(|e| e.to_string())?;
    match deps.querier.raw_query(&bin) {
        cosmwasm_std::SystemResult::Ok(cosmwasm_std::ContractResult::Ok(b)) => Ok(b),
        cosmwasm_std::SystemResult::Ok(cosmwasm_std::ContractResult::Err(e)) => Err(e),
        cosmwasm_std::SystemResult::Err(e) => Err(e.to_string()),
    }
}

fn read_varint(b: &[u8], i: &mut usize) -> Option<u64> {
    let mut v: u64 = 0;
    for shift in (0..64).step_by(7) {
        let byte = *b.get(*i)?;
        *i += 1;
        v |= ((byte & 0x7f) as u64) << shift;
        if byte & 0x80 == 0 {
            return Some(v);
        }
    }
    None
}

/// Minimal protobuf reader for `QueryDidResponse { DidInfo info = 1 }`:
/// DidInfo { string did = 1; DidStatus status = 4; KycLevel kycLevel = 6; ... }.
/// Returns (did_present, status, kyc_level).
fn parse_did_proto(b: &[u8]) -> Option<(bool, u64, u64)> {
    fn fields(b: &[u8], mut f: impl FnMut(u64, u64, &[u8])) -> Option<()> {
        let mut i = 0;
        while i < b.len() {
            let key = read_varint(b, &mut i)?;
            let (num, wt) = (key >> 3, key & 7);
            match wt {
                0 => {
                    let v = read_varint(b, &mut i)?;
                    f(num, v, &[]);
                }
                2 => {
                    let len = read_varint(b, &mut i)? as usize;
                    let end = i.checked_add(len)?;
                    let slice = b.get(i..end)?;
                    f(num, 0, slice);
                    i = end;
                }
                1 => i += 8,
                5 => i += 4,
                _ => return None,
            }
        }
        Some(())
    }
    let mut info: Option<Vec<u8>> = None;
    fields(b, |num, _, s| {
        if num == 1 {
            info = Some(s.to_vec());
        }
    })?;
    let info = info?;
    let (mut did, mut status, mut level) = (false, 0u64, 0u64);
    fields(&info, |num, v, s| match num {
        1 => did = !s.is_empty(),
        4 => status = v,
        6 => level = v,
        _ => {}
    })?;
    Some((did, status, level))
}

/// KYC level from the x/did answer. ME Hub's wasmd may answer in proto-JSON or raw protobuf;
/// both are handled. A deactivated DID keeps its level on ME Hub, so status must be ACTIVE.
pub fn kyc_from_did_bytes(bytes: &[u8]) -> u8 {
    if let Ok(DidResponse { info: Some(info) }) = cosmwasm_std::from_json::<DidResponse>(bytes) {
        let active = info.status == "DID_STATUS_ACTIVE" || info.status == "1";
        return if !info.did.is_empty() && active {
            parse_kyc_level(&info.kyc_level)
        } else {
            0
        };
    }
    match parse_did_proto(bytes) {
        Some((true, 1, level)) => level.min(5) as u8,
        _ => 0,
    }
}

pub fn me_id_kyc_level(deps: Deps, address: &Addr) -> u8 {
    match raw_did(deps, address) {
        Ok(b) => kyc_from_did_bytes(&b),
        Err(_) => 0,
    }
}

pub fn linked_payload(contract: &Addr, event_id: u64, window: u64, attendee: &Addr) -> String {
    format!("beaconpass-link:{contract}:{event_id}:{window}:{attendee}")
}

fn check_window(env: &Env, window: u64) -> Result<(), ContractError> {
    let now_window = env.block.time.seconds() / WINDOW_SECONDS;
    if window < now_window.saturating_sub(WINDOW_GRACE_PAST)
        || window > now_window.saturating_add(WINDOW_GRACE_FUTURE)
    {
        return Err(ContractError::CodeExpired {});
    }
    Ok(())
}

fn verify_door(deps: Deps, event: &Event, payload: &str, signature: &Binary) -> Result<(), ContractError> {
    let hash = Sha256::digest(payload.as_bytes());
    let ok = deps
        .api
        .secp256k1_verify(&hash, signature, &event.checkin_pubkey)
        .map_err(|_| ContractError::InvalidSignature {})?;
    if !ok {
        return Err(ContractError::InvalidSignature {});
    }
    Ok(())
}

pub fn checkin_payload(contract: &Addr, event_id: u64, window: u64) -> String {
    format!("beaconpass:{contract}:{event_id}:{window}")
}

// ---------- execute ----------

#[allow(clippy::too_many_arguments)]
fn create_event(
    deps: DepsMut,
    env: Env,
    info: MessageInfo,
    title: String,
    venue: String,
    starts_at: u64,
    ends_at: u64,
    capacity: u32,
    ticket_price: Uint128,
    checkin_pubkey: Binary,
    reward_per_attendee: Uint128,
    min_kyc_level: u8,
    require_link: bool,
) -> Result<Response, ContractError> {
    let mut config = CONFIG.load(deps.storage)?;
    let invalid = |r: &str| ContractError::InvalidEvent {
        reason: r.to_string(),
    };
    let title = title.trim().to_string();
    if title.is_empty() || title.chars().count() > MAX_TITLE {
        return Err(invalid("title must be 1-80 characters"));
    }
    if venue.chars().count() > MAX_VENUE {
        return Err(invalid("venue must be at most 120 characters"));
    }
    if ends_at <= starts_at {
        return Err(invalid("ends_at must be after starts_at"));
    }
    if ends_at <= env.block.time.seconds() {
        return Err(invalid("event already ended"));
    }
    if capacity == 0 {
        return Err(invalid("capacity must be > 0"));
    }
    if checkin_pubkey.len() != 33 {
        return Err(invalid("checkin_pubkey must be a 33-byte compressed secp256k1 key"));
    }
    if k256::PublicKey::from_sec1_bytes(checkin_pubkey.as_slice()).is_err() {
        return Err(invalid("checkin_pubkey is not a valid secp256k1 point"));
    }
    if min_kyc_level > 5 {
        return Err(invalid("min_kyc_level must be 0-5"));
    }
    let pool = paid_amount(&info, &config.denom)?;

    let id = config.next_event_id;
    config.next_event_id += 1;
    CONFIG.save(deps.storage, &config)?;

    let event = Event {
        id,
        organizer: info.sender.clone(),
        title,
        venue,
        starts_at,
        ends_at,
        capacity,
        ticket_price,
        checkin_pubkey,
        reward_per_attendee,
        reward_pool: pool,
        sold: 0,
        attended: 0,
        escrow: Uint128::zero(),
        status: EventStatus::Open,
        min_kyc_level,
        require_link,
    };
    EVENTS.save(deps.storage, id, &event)?;

    Ok(Response::new()
        .add_attribute("action", "create_event")
        .add_attribute("event_id", id.to_string())
        .add_attribute("organizer", info.sender)
        .add_attribute("reward_pool", pool))
}

fn buy_ticket(
    deps: DepsMut,
    env: Env,
    info: MessageInfo,
    event_id: u64,
) -> Result<Response, ContractError> {
    let config = CONFIG.load(deps.storage)?;
    let mut event = load_event(deps.as_ref(), event_id)?;
    if event.status != EventStatus::Open {
        return Err(ContractError::EventNotOpen {});
    }
    // Walk-ins allowed until the event ends.
    if env.block.time.seconds() >= event.ends_at {
        return Err(ContractError::SalesClosed {});
    }
    if event.sold >= event.capacity {
        return Err(ContractError::SoldOut {});
    }
    if TICKETS.has(deps.storage, (event_id, &info.sender)) {
        return Err(ContractError::AlreadyHasTicket {});
    }
    if event.min_kyc_level > 0 {
        let actual = me_id_kyc_level(deps.as_ref(), &info.sender);
        if actual < event.min_kyc_level {
            return Err(ContractError::KycRequired {
                required: event.min_kyc_level,
                actual,
            });
        }
    }
    let paid = paid_amount(&info, &config.denom)?;
    if paid != event.ticket_price {
        return Err(ContractError::WrongPayment {
            expected: event.ticket_price,
            denom: config.denom,
        });
    }

    event.sold += 1;
    event.escrow += paid;
    EVENTS.save(deps.storage, event_id, &event)?;
    TICKETS.save(
        deps.storage,
        (event_id, &info.sender),
        &Ticket {
            paid,
            bought_at: env.block.time.seconds(),
            checked_in_at: None,
            reward_paid: Uint128::zero(),
        },
    )?;

    Ok(Response::new()
        .add_attribute("action", "buy_ticket")
        .add_attribute("event_id", event_id.to_string())
        .add_attribute("attendee", info.sender)
        .add_attribute("paid", paid))
}

fn refund_ticket(
    deps: DepsMut,
    env: Env,
    info: MessageInfo,
    event_id: u64,
) -> Result<Response, ContractError> {
    let config = CONFIG.load(deps.storage)?;
    let mut event = load_event(deps.as_ref(), event_id)?;
    let ticket = TICKETS
        .may_load(deps.storage, (event_id, &info.sender))?
        .ok_or(ContractError::NoTicket {})?;

    let allowed = match event.status {
        // Cancelled: every ticket gets its money back (checked-in or not), otherwise it would be stuck.
        EventStatus::Cancelled => !ticket.paid.is_zero() || ticket.checked_in_at.is_none(),
        EventStatus::Open => {
            ticket.checked_in_at.is_none() && env.block.time.seconds() < event.starts_at
        }
        EventStatus::Settled => false,
    };
    if !allowed {
        return Err(ContractError::RefundNotAllowed {});
    }

    TICKETS.remove(deps.storage, (event_id, &info.sender));
    event.sold -= 1;
    event.escrow -= ticket.paid;
    EVENTS.save(deps.storage, event_id, &event)?;

    let mut res = Response::new()
        .add_attribute("action", "refund_ticket")
        .add_attribute("event_id", event_id.to_string())
        .add_attribute("attendee", info.sender.clone())
        .add_attribute("refund", ticket.paid);
    if let Some(m) = send(&info.sender, ticket.paid, &config.denom) {
        res = res.add_message(m);
    }
    Ok(res)
}

fn self_check_in(
    deps: DepsMut,
    env: Env,
    info: MessageInfo,
    event_id: u64,
    window: u64,
    signature: Binary,
) -> Result<Response, ContractError> {
    let event = load_event(deps.as_ref(), event_id)?;
    if event.require_link {
        return Err(ContractError::LinkRequired {});
    }
    check_window(&env, window)?;
    let payload = checkin_payload(&env.contract.address, event_id, window);
    verify_door(deps.as_ref(), &event, &payload, &signature)?;
    do_check_in(deps, env, event, info.sender, "self")
}

fn linked_check_in(
    deps: DepsMut,
    env: Env,
    info: MessageInfo,
    event_id: u64,
    window: u64,
    signature: Binary,
) -> Result<Response, ContractError> {
    let event = load_event(deps.as_ref(), event_id)?;
    check_window(&env, window)?;
    let payload = linked_payload(&env.contract.address, event_id, window, &info.sender);
    verify_door(deps.as_ref(), &event, &payload, &signature)?;
    do_check_in(deps, env, event, info.sender, "linked")
}

fn staff_check_in(
    deps: DepsMut,
    env: Env,
    info: MessageInfo,
    event_id: u64,
    attendee: String,
) -> Result<Response, ContractError> {
    let event = load_event(deps.as_ref(), event_id)?;
    if info.sender != event.organizer {
        return Err(ContractError::Unauthorized {});
    }
    let attendee = deps.api.addr_validate(&attendee)?;
    do_check_in(deps, env, event, attendee, "staff")
}

fn do_check_in(
    deps: DepsMut,
    env: Env,
    mut event: Event,
    attendee: Addr,
    method: &str,
) -> Result<Response, ContractError> {
    let config = CONFIG.load(deps.storage)?;
    if event.status != EventStatus::Open {
        return Err(ContractError::EventNotOpen {});
    }
    let now = env.block.time.seconds();
    if now + EARLY_CHECKIN_SECONDS < event.starts_at || now > event.ends_at {
        return Err(ContractError::CheckInClosed {});
    }
    let mut ticket = TICKETS
        .may_load(deps.storage, (event.id, &attendee))?
        .ok_or(ContractError::NoTicket {})?;
    if ticket.checked_in_at.is_some() {
        return Err(ContractError::AlreadyCheckedIn {});
    }
    // Re-check ME ID at the door too: a DID deactivated after buying must not check in.
    if event.min_kyc_level > 0 {
        let actual = me_id_kyc_level(deps.as_ref(), &attendee);
        if actual < event.min_kyc_level {
            return Err(ContractError::KycRequired {
                required: event.min_kyc_level,
                actual,
            });
        }
    }

    let reward = if !event.reward_per_attendee.is_zero()
        && event.reward_pool >= event.reward_per_attendee
    {
        event.reward_per_attendee
    } else {
        Uint128::zero()
    };
    event.reward_pool -= reward;
    event.attended += 1;
    ticket.checked_in_at = Some(now);
    ticket.reward_paid = reward;

    EVENTS.save(deps.storage, event.id, &event)?;
    TICKETS.save(deps.storage, (event.id, &attendee), &ticket)?;
    BADGES.save(deps.storage, (&attendee, event.id), &now)?;

    let mut res = Response::new()
        .add_attribute("action", "check_in")
        .add_attribute("method", method)
        .add_attribute("event_id", event.id.to_string())
        .add_attribute("attendee", attendee.clone())
        .add_attribute("reward", reward);
    if let Some(m) = send(&attendee, reward, &config.denom) {
        res = res.add_message(m);
    }
    Ok(res)
}

fn top_up(deps: DepsMut, info: MessageInfo, event_id: u64) -> Result<Response, ContractError> {
    let config = CONFIG.load(deps.storage)?;
    let mut event = load_event(deps.as_ref(), event_id)?;
    if event.status != EventStatus::Open {
        return Err(ContractError::EventNotOpen {});
    }
    let amount = paid_amount(&info, &config.denom)?;
    event.reward_pool += amount;
    EVENTS.save(deps.storage, event_id, &event)?;
    Ok(Response::new()
        .add_attribute("action", "top_up_rewards")
        .add_attribute("event_id", event_id.to_string())
        .add_attribute("sponsor", info.sender)
        .add_attribute("amount", amount))
}

fn cancel_event(
    deps: DepsMut,
    env: Env,
    info: MessageInfo,
    event_id: u64,
) -> Result<Response, ContractError> {
    let config = CONFIG.load(deps.storage)?;
    let mut event = load_event(deps.as_ref(), event_id)?;
    if info.sender != event.organizer {
        return Err(ContractError::Unauthorized {});
    }
    if event.status != EventStatus::Open || env.block.time.seconds() >= event.ends_at {
        return Err(ContractError::EventNotOpen {});
    }
    let pool = event.reward_pool;
    event.reward_pool = Uint128::zero();
    event.status = EventStatus::Cancelled;
    EVENTS.save(deps.storage, event_id, &event)?;

    let mut res = Response::new()
        .add_attribute("action", "cancel_event")
        .add_attribute("event_id", event_id.to_string());
    if let Some(m) = send(&event.organizer, pool, &config.denom) {
        res = res.add_message(m);
    }
    Ok(res)
}

fn settle(
    deps: DepsMut,
    env: Env,
    info: MessageInfo,
    event_id: u64,
) -> Result<Response, ContractError> {
    let config = CONFIG.load(deps.storage)?;
    let mut event = load_event(deps.as_ref(), event_id)?;
    if info.sender != event.organizer {
        return Err(ContractError::Unauthorized {});
    }
    if event.status != EventStatus::Open {
        return Err(ContractError::EventNotOpen {});
    }
    if env.block.time.seconds() <= event.ends_at {
        return Err(ContractError::NotEnded {});
    }
    let payout = event.escrow + event.reward_pool;
    event.escrow = Uint128::zero();
    event.reward_pool = Uint128::zero();
    event.status = EventStatus::Settled;
    EVENTS.save(deps.storage, event_id, &event)?;

    let mut res = Response::new()
        .add_attribute("action", "settle")
        .add_attribute("event_id", event_id.to_string())
        .add_attribute("payout", payout);
    if let Some(m) = send(&event.organizer, payout, &config.denom) {
        res = res.add_message(m);
    }
    Ok(res)
}

// ---------- series ----------

const MAX_SERIES_EVENTS: usize = 50;

fn load_series(deps: Deps, id: u64) -> Result<Series, ContractError> {
    SERIES
        .may_load(deps.storage, id)?
        .ok_or(ContractError::SeriesNotFound { id })
}

fn series_attended(deps: Deps, s: &Series, who: &Addr) -> u32 {
    s.event_ids
        .iter()
        .filter(|id| BADGES.has(deps.storage, (who, **id)))
        .count() as u32
}

#[allow(clippy::too_many_arguments)]
fn create_series(
    deps: DepsMut,
    env: Env,
    info: MessageInfo,
    title: String,
    threshold: u32,
    bonus: Uint128,
    closes_at: u64,
    event_ids: Vec<u64>,
) -> Result<Response, ContractError> {
    let config = CONFIG.load(deps.storage)?;
    let invalid = |r: &str| ContractError::InvalidEvent {
        reason: r.to_string(),
    };
    let title = title.trim().to_string();
    if title.is_empty() || title.chars().count() > MAX_TITLE {
        return Err(invalid("title must be 1-80 characters"));
    }
    if threshold == 0 || threshold as usize > MAX_SERIES_EVENTS {
        return Err(invalid("threshold must be 1-50"));
    }
    if bonus.is_zero() {
        return Err(invalid("bonus must be > 0"));
    }
    if closes_at <= env.block.time.seconds() {
        return Err(invalid("closes_at must be in the future"));
    }
    if event_ids.len() > MAX_SERIES_EVENTS {
        return Err(invalid("series is full (50 events)"));
    }
    let mut unique: Vec<u64> = Vec::with_capacity(event_ids.len());
    for eid in event_ids {
        let e = load_event(deps.as_ref(), eid)?;
        if e.organizer != info.sender {
            return Err(ContractError::Unauthorized {});
        }
        if !unique.contains(&eid) {
            unique.push(eid);
        }
    }
    let pool = paid_amount(&info, &config.denom)?;
    let id = NEXT_SERIES_ID.may_load(deps.storage)?.unwrap_or(1);
    NEXT_SERIES_ID.save(deps.storage, &(id + 1))?;
    SERIES.save(
        deps.storage,
        id,
        &Series {
            id,
            organizer: info.sender.clone(),
            title,
            event_ids: unique,
            threshold,
            bonus,
            pool,
            closes_at,
            claimed: 0,
        },
    )?;
    Ok(Response::new()
        .add_attribute("action", "create_series")
        .add_attribute("series_id", id.to_string())
        .add_attribute("pool", pool))
}

fn add_to_series(
    deps: DepsMut,
    info: MessageInfo,
    series_id: u64,
    event_id: u64,
) -> Result<Response, ContractError> {
    let mut s = load_series(deps.as_ref(), series_id)?;
    let event = load_event(deps.as_ref(), event_id)?;
    if info.sender != s.organizer || event.organizer != s.organizer {
        return Err(ContractError::Unauthorized {});
    }
    if s.event_ids.contains(&event_id) {
        return Err(ContractError::InvalidEvent {
            reason: "event already in series".into(),
        });
    }
    if s.event_ids.len() >= MAX_SERIES_EVENTS {
        return Err(ContractError::InvalidEvent {
            reason: "series is full (50 events)".into(),
        });
    }
    s.event_ids.push(event_id);
    SERIES.save(deps.storage, series_id, &s)?;
    Ok(Response::new()
        .add_attribute("action", "add_to_series")
        .add_attribute("series_id", series_id.to_string())
        .add_attribute("event_id", event_id.to_string()))
}

fn claim_series(
    deps: DepsMut,
    env: Env,
    info: MessageInfo,
    series_id: u64,
) -> Result<Response, ContractError> {
    let config = CONFIG.load(deps.storage)?;
    let mut s = load_series(deps.as_ref(), series_id)?;
    if SERIES_CLAIMS.has(deps.storage, (series_id, &info.sender)) {
        return Err(ContractError::AlreadyClaimed {});
    }
    let attended = series_attended(deps.as_ref(), &s, &info.sender);
    if attended < s.threshold {
        return Err(ContractError::SeriesNotComplete {
            attended,
            threshold: s.threshold,
        });
    }
    if s.pool < s.bonus {
        return Err(ContractError::PoolEmpty {});
    }
    s.pool -= s.bonus;
    s.claimed += 1;
    SERIES.save(deps.storage, series_id, &s)?;
    SERIES_CLAIMS.save(
        deps.storage,
        (series_id, &info.sender),
        &env.block.time.seconds(),
    )?;
    let mut res = Response::new()
        .add_attribute("action", "claim_series_bonus")
        .add_attribute("series_id", series_id.to_string())
        .add_attribute("attendee", info.sender.clone())
        .add_attribute("bonus", s.bonus);
    if let Some(m) = send(&info.sender, s.bonus, &config.denom) {
        res = res.add_message(m);
    }
    Ok(res)
}

fn close_series(
    deps: DepsMut,
    env: Env,
    info: MessageInfo,
    series_id: u64,
) -> Result<Response, ContractError> {
    let config = CONFIG.load(deps.storage)?;
    let mut s = load_series(deps.as_ref(), series_id)?;
    if info.sender != s.organizer {
        return Err(ContractError::Unauthorized {});
    }
    if env.block.time.seconds() <= s.closes_at {
        return Err(ContractError::SeriesOpen {});
    }
    let left = s.pool;
    s.pool = Uint128::zero();
    SERIES.save(deps.storage, series_id, &s)?;
    let mut res = Response::new()
        .add_attribute("action", "close_series")
        .add_attribute("series_id", series_id.to_string())
        .add_attribute("returned", left);
    if let Some(m) = send(&s.organizer, left, &config.denom) {
        res = res.add_message(m);
    }
    Ok(res)
}

// ---------- query ----------

/// Upgrade in place (admin = deployer). State layout is append-only, so nothing to transform yet.
#[cfg_attr(not(feature = "library"), entry_point)]
pub fn migrate(deps: DepsMut, _env: Env, _msg: Empty) -> StdResult<Response> {
    set_contract_version(deps.storage, CONTRACT_NAME, CONTRACT_VERSION)?;
    Ok(Response::new().add_attribute("action", "migrate").add_attribute("version", CONTRACT_VERSION))
}

#[cfg_attr(not(feature = "library"), entry_point)]
pub fn query(deps: Deps, env: Env, msg: QueryMsg) -> StdResult<Binary> {
    match msg {
        QueryMsg::Config {} => to_json_binary(&CONFIG.load(deps.storage)?),
        QueryMsg::Event { event_id } => to_json_binary(&EVENTS.load(deps.storage, event_id)?),
        QueryMsg::Events { start_after, limit } => {
            let limit = limit.unwrap_or(DEFAULT_LIMIT).min(MAX_LIMIT) as usize;
            let min = start_after.map(Bound::exclusive);
            let events = EVENTS
                .range(deps.storage, min, None, Order::Ascending)
                .take(limit)
                .map(|r| r.map(|(_, e)| e))
                .collect::<StdResult<Vec<_>>>()?;
            to_json_binary(&EventsResponse { events })
        }
        QueryMsg::Ticket { event_id, attendee } => {
            let addr = deps.api.addr_validate(&attendee)?;
            let ticket = TICKETS.may_load(deps.storage, (event_id, &addr))?;
            to_json_binary(&TicketResponse { ticket })
        }
        QueryMsg::Badges {
            owner,
            start_after,
            limit,
        } => {
            let addr = deps.api.addr_validate(&owner)?;
            let limit = limit.unwrap_or(DEFAULT_LIMIT).min(MAX_LIMIT) as usize;
            let min = start_after.map(Bound::exclusive);
            let badges = BADGES
                .prefix(&addr)
                .range(deps.storage, min, None, Order::Ascending)
                .take(limit)
                .map(|r| {
                    let (event_id, checked_in_at) = r?;
                    let title = EVENTS.load(deps.storage, event_id)?.title;
                    Ok(Badge {
                        event_id,
                        title,
                        checked_in_at,
                    })
                })
                .collect::<StdResult<Vec<_>>>()?;
            to_json_binary(&BadgesResponse { badges })
        }
        QueryMsg::Attendees {
            event_id,
            start_after,
            limit,
        } => {
            let limit = limit.unwrap_or(DEFAULT_LIMIT).min(MAX_ATTENDEE_LIMIT) as usize;
            let after = start_after
                .map(|a| deps.api.addr_validate(&a))
                .transpose()?;
            let min = after.as_ref().map(Bound::exclusive);
            let attendees = TICKETS
                .prefix(event_id)
                .range(deps.storage, min, None, Order::Ascending)
                .take(limit)
                .map(|r| {
                    let (addr, ticket) = r?;
                    Ok(Attendee {
                        address: addr.into_string(),
                        ticket,
                    })
                })
                .collect::<StdResult<Vec<_>>>()?;
            to_json_binary(&AttendeesResponse { attendees })
        }
        QueryMsg::Series { series_id } => to_json_binary(&SERIES.load(deps.storage, series_id)?),
        QueryMsg::SeriesList { start_after, limit } => {
            let limit = limit.unwrap_or(DEFAULT_LIMIT).min(MAX_LIMIT) as usize;
            let min = start_after.map(Bound::exclusive);
            let series = SERIES
                .range(deps.storage, min, None, Order::Ascending)
                .take(limit)
                .map(|r| r.map(|(_, s)| s))
                .collect::<StdResult<Vec<_>>>()?;
            to_json_binary(&SeriesListResponse { series })
        }
        QueryMsg::SeriesProgress { series_id, address } => {
            let addr = deps.api.addr_validate(&address)?;
            let s = SERIES.load(deps.storage, series_id)?;
            to_json_binary(&SeriesProgressResponse {
                attended: series_attended(deps, &s, &addr),
                threshold: s.threshold,
                claimed: SERIES_CLAIMS.has(deps.storage, (series_id, &addr)),
            })
        }
        QueryMsg::DidDebug { address } => {
            let addr = deps.api.addr_validate(&address)?;
            let out = match raw_did(deps, &addr) {
                Ok(b) => format!(
                    "ok len={} b64={} utf8={}",
                    b.len(),
                    b.to_base64(),
                    String::from_utf8_lossy(b.as_slice())
                ),
                Err(e) => format!("err {e}"),
            };
            to_json_binary(&out)
        }
        QueryMsg::KycLevel { address } => {
            let addr = deps.api.addr_validate(&address)?;
            to_json_binary(&me_id_kyc_level(deps, &addr))
        }
        QueryMsg::LinkedPayload {
            event_id,
            window,
            attendee,
        } => {
            let addr = deps.api.addr_validate(&attendee)?;
            to_json_binary(&linked_payload(&env.contract.address, event_id, window, &addr))
        }
        QueryMsg::CheckinPayload { event_id, window } => {
            to_json_binary(&checkin_payload(&env.contract.address, event_id, window))
        }
    }
}
