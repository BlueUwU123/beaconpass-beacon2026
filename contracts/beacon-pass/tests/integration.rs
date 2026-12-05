use beacon_pass::contract::{checkin_payload, execute, instantiate, query, WINDOW_SECONDS};
use beacon_pass::msg::{BadgesResponse, ExecuteMsg, InstantiateMsg, QueryMsg, TicketResponse};
use beacon_pass::state::{Event, EventStatus};
use cosmwasm_std::{coins, Addr, Binary, Empty, Uint128};
use cw_multi_test::{App, AppBuilder, Contract, ContractWrapper, Executor};
use k256::ecdsa::{signature::hazmat::PrehashSigner, Signature, SigningKey};
use sha2::{Digest, Sha256};

const DENOM: &str = "umec";

fn contract() -> Box<dyn Contract<Empty>> {
    Box::new(ContractWrapper::new(execute, instantiate, query))
}

struct Ctx {
    app: App,
    addr: Addr,
    door: SigningKey,
}

fn org() -> Addr {
    Addr::unchecked("organizer")
}
fn alice() -> Addr {
    Addr::unchecked("alice")
}
fn bob() -> Addr {
    Addr::unchecked("bob")
}

fn setup() -> Ctx {
    let mut app = AppBuilder::new().build(|router, _, storage| {
        for who in [org(), alice(), bob()] {
            router
                .bank
                .init_balance(storage, &who, coins(1_000_000_000, DENOM))
                .unwrap();
        }
    });
    let code = app.store_code(contract());
    let addr = app
        .instantiate_contract(code, org(), &InstantiateMsg { denom: None }, &[], "beacon", None)
        .unwrap();
    let door = SigningKey::from_slice(&[7u8; 32]).unwrap();
    Ctx { app, addr, door }
}

fn now(app: &App) -> u64 {
    app.block_info().time.seconds()
}

fn pubkey(k: &SigningKey) -> Binary {
    Binary::from(k.verifying_key().to_encoded_point(true).as_bytes().to_vec())
}

fn sign(ctx: &Ctx, event_id: u64, window: u64) -> Binary {
    let payload = checkin_payload(&ctx.addr, event_id, window);
    let hash = Sha256::digest(payload.as_bytes());
    let sig: Signature = ctx.door.sign_prehash(&hash).unwrap();
    Binary::from(sig.to_bytes().to_vec())
}

fn create(ctx: &mut Ctx, price: u128, reward: u128, pool: u128, capacity: u32) -> u64 {
    let t = now(&ctx.app);
    let funds = if pool > 0 { coins(pool, DENOM) } else { vec![] };
    let res = ctx
        .app
        .execute_contract(
            org(),
            ctx.addr.clone(),
            &ExecuteMsg::CreateEvent {
                title: "BEACON Demo Day".into(),
                venue: "Taipei".into(),
                starts_at: t + 600,
                ends_at: t + 7200,
                capacity,
                ticket_price: Uint128::new(price),
                checkin_pubkey: pubkey(&ctx.door),
                reward_per_attendee: Uint128::new(reward),
                min_kyc_level: None, require_link: None,
            },
            &funds,
        )
        .unwrap();
    let id = res
        .events
        .iter()
        .flat_map(|e| e.attributes.iter())
        .find(|a| a.key == "event_id")
        .unwrap()
        .value
        .parse()
        .unwrap();
    id
}

fn event(ctx: &Ctx, id: u64) -> Event {
    ctx.app
        .wrap()
        .query_wasm_smart(&ctx.addr, &QueryMsg::Event { event_id: id })
        .unwrap()
}

fn bal(ctx: &Ctx, who: &Addr) -> u128 {
    ctx.app.wrap().query_balance(who, DENOM).unwrap().amount.u128()
}

fn advance(app: &mut App, secs: u64) {
    app.update_block(|b| {
        b.time = b.time.plus_seconds(secs);
        b.height += secs / 5;
    });
}

#[test]
fn full_flow_buy_checkin_reward_settle() {
    let mut ctx = setup();
    let id = create(&mut ctx, 1_000_000, 200_000, 1_000_000, 100);
    assert_eq!(bal(&ctx, &org()), 999_000_000);

    ctx.app
        .execute_contract(alice(), ctx.addr.clone(), &ExecuteMsg::BuyTicket { event_id: id }, &coins(1_000_000, DENOM))
        .unwrap();
    assert_eq!(event(&ctx, id).escrow.u128(), 1_000_000);

    advance(&mut ctx.app, 700);
    let w = now(&ctx.app) / WINDOW_SECONDS;
    let sig = sign(&ctx, id, w);
    ctx.app
        .execute_contract(alice(), ctx.addr.clone(), &ExecuteMsg::CheckIn { event_id: id, window: w, signature: sig }, &[])
        .unwrap();
    // paid 1 MEC, got 0.2 MEC reward back
    assert_eq!(bal(&ctx, &alice()), 1_000_000_000 - 1_000_000 + 200_000);

    let badges: BadgesResponse = ctx
        .app
        .wrap()
        .query_wasm_smart(&ctx.addr, &QueryMsg::Badges { owner: "alice".into(), start_after: None, limit: None })
        .unwrap();
    assert_eq!(badges.badges.len(), 1);
    assert_eq!(badges.badges[0].title, "BEACON Demo Day");

    // cannot settle early
    let err = ctx
        .app
        .execute_contract(org(), ctx.addr.clone(), &ExecuteMsg::Settle { event_id: id }, &[])
        .unwrap_err();
    assert!(err.root_cause().to_string().contains("not ended"));

    advance(&mut ctx.app, 7200);
    ctx.app
        .execute_contract(org(), ctx.addr.clone(), &ExecuteMsg::Settle { event_id: id }, &[])
        .unwrap();
    // organizer: -1 MEC pool, +1 MEC ticket, +0.8 MEC leftover pool
    assert_eq!(bal(&ctx, &org()), 1_000_000_000 + 800_000);
    assert_eq!(bal(&ctx, &ctx.addr.clone()), 0);
    assert_eq!(event(&ctx, id).status, EventStatus::Settled);
}

#[test]
fn rejects_bad_signature_expired_code_and_double_checkin() {
    let mut ctx = setup();
    let id = create(&mut ctx, 0, 0, 0, 10);
    ctx.app
        .execute_contract(alice(), ctx.addr.clone(), &ExecuteMsg::BuyTicket { event_id: id }, &[])
        .unwrap();
    advance(&mut ctx.app, 700);
    let w = now(&ctx.app) / WINDOW_SECONDS;

    // signed by the wrong key
    let other = SigningKey::from_slice(&[9u8; 32]).unwrap();
    let hash = Sha256::digest(checkin_payload(&ctx.addr, id, w).as_bytes());
    let bad: Signature = other.sign_prehash(&hash).unwrap();
    let err = ctx
        .app
        .execute_contract(alice(), ctx.addr.clone(), &ExecuteMsg::CheckIn { event_id: id, window: w, signature: Binary::from(bad.to_bytes().to_vec()) }, &[])
        .unwrap_err();
    assert!(err.root_cause().to_string().contains("invalid check-in signature"));

    // a code screenshotted 5 minutes ago
    let old = w - 10;
    let sig_old = sign(&ctx, id, old);
    let err = ctx
        .app
        .execute_contract(alice(), ctx.addr.clone(), &ExecuteMsg::CheckIn { event_id: id, window: old, signature: sig_old }, &[])
        .unwrap_err();
    assert!(err.root_cause().to_string().contains("expired"));

    // valid code but bob has no ticket
    let sig = sign(&ctx, id, w);
    let err = ctx
        .app
        .execute_contract(bob(), ctx.addr.clone(), &ExecuteMsg::CheckIn { event_id: id, window: w, signature: sig.clone() }, &[])
        .unwrap_err();
    assert!(err.root_cause().to_string().contains("no ticket"));

    ctx.app
        .execute_contract(alice(), ctx.addr.clone(), &ExecuteMsg::CheckIn { event_id: id, window: w, signature: sig.clone() }, &[])
        .unwrap();
    let err = ctx
        .app
        .execute_contract(alice(), ctx.addr.clone(), &ExecuteMsg::CheckIn { event_id: id, window: w, signature: sig }, &[])
        .unwrap_err();
    assert!(err.root_cause().to_string().contains("already checked in"));
}

#[test]
fn staff_checkin_only_by_organizer() {
    let mut ctx = setup();
    let id = create(&mut ctx, 0, 100, 150, 10);
    for who in [alice(), bob()] {
        ctx.app
            .execute_contract(who, ctx.addr.clone(), &ExecuteMsg::BuyTicket { event_id: id }, &[])
            .unwrap();
    }
    advance(&mut ctx.app, 700);
    let err = ctx
        .app
        .execute_contract(bob(), ctx.addr.clone(), &ExecuteMsg::StaffCheckIn { event_id: id, attendee: "alice".into() }, &[])
        .unwrap_err();
    assert!(err.root_cause().to_string().contains("unauthorized"));

    for who in ["alice", "bob"] {
        ctx.app
            .execute_contract(org(), ctx.addr.clone(), &ExecuteMsg::StaffCheckIn { event_id: id, attendee: who.into() }, &[])
            .unwrap();
    }
    // pool 150 covers only one 100 reward; second attendee gets 0, no failure
    assert_eq!(bal(&ctx, &alice()), 1_000_000_100);
    assert_eq!(bal(&ctx, &bob()), 1_000_000_000);
    assert_eq!(event(&ctx, id).attended, 2);
}

#[test]
fn capacity_refund_and_cancel() {
    let mut ctx = setup();
    let id = create(&mut ctx, 500, 0, 1000, 1);
    ctx.app
        .execute_contract(alice(), ctx.addr.clone(), &ExecuteMsg::BuyTicket { event_id: id }, &coins(500, DENOM))
        .unwrap();
    // wrong amount / sold out
    let err = ctx
        .app
        .execute_contract(bob(), ctx.addr.clone(), &ExecuteMsg::BuyTicket { event_id: id }, &coins(500, DENOM))
        .unwrap_err();
    assert!(err.root_cause().to_string().contains("sold out"));

    // refund before start frees the seat
    ctx.app
        .execute_contract(alice(), ctx.addr.clone(), &ExecuteMsg::RefundTicket { event_id: id }, &[])
        .unwrap();
    assert_eq!(bal(&ctx, &alice()), 1_000_000_000);
    let err = ctx
        .app
        .execute_contract(bob(), ctx.addr.clone(), &ExecuteMsg::BuyTicket { event_id: id }, &coins(400, DENOM))
        .unwrap_err();
    assert!(err.root_cause().to_string().contains("wrong payment"));
    ctx.app
        .execute_contract(bob(), ctx.addr.clone(), &ExecuteMsg::BuyTicket { event_id: id }, &coins(500, DENOM))
        .unwrap();

    // after start, refunds are closed...
    advance(&mut ctx.app, 700);
    let err = ctx
        .app
        .execute_contract(bob(), ctx.addr.clone(), &ExecuteMsg::RefundTicket { event_id: id }, &[])
        .unwrap_err();
    assert!(err.root_cause().to_string().contains("refund not allowed"));

    // ...unless the organizer cancels
    ctx.app
        .execute_contract(org(), ctx.addr.clone(), &ExecuteMsg::CancelEvent { event_id: id }, &[])
        .unwrap();
    assert_eq!(bal(&ctx, &org()), 1_000_000_000);
    ctx.app
        .execute_contract(bob(), ctx.addr.clone(), &ExecuteMsg::RefundTicket { event_id: id }, &[])
        .unwrap();
    assert_eq!(bal(&ctx, &bob()), 1_000_000_000);
    let t: TicketResponse = ctx
        .app
        .wrap()
        .query_wasm_smart(&ctx.addr, &QueryMsg::Ticket { event_id: id, attendee: "bob".into() })
        .unwrap();
    assert!(t.ticket.is_none());
}

#[test]
fn validates_event_input() {
    let mut ctx = setup();
    let t = now(&ctx.app);
    let err = ctx
        .app
        .execute_contract(
            org(),
            ctx.addr.clone(),
            &ExecuteMsg::CreateEvent {
                title: "x".into(),
                venue: "".into(),
                starts_at: t + 10,
                ends_at: t + 20,
                capacity: 5,
                ticket_price: Uint128::zero(),
                checkin_pubkey: Binary::from(vec![1u8; 10]),
                reward_per_attendee: Uint128::zero(),
                min_kyc_level: None, require_link: None,
            },
            &[],
        )
        .unwrap_err();
    assert!(err.root_cause().to_string().contains("33-byte"));
}

/// Cross-check with the frontend signer (@noble/curves, app/src/door.ts):
/// priv = [5u8; 32], payload "beaconpass:contract0:1:58000000".
#[test]
fn accepts_signature_from_web_door_signer() {
    let mut ctx = setup();
    assert_eq!(ctx.addr.as_str(), "contract0");
    ctx.app.update_block(|b| b.time = cosmwasm_std::Timestamp::from_seconds(58_000_000 * 30 + 5));
    let t = now(&ctx.app);
    use base64::Engine;
    let b64 = base64::engine::general_purpose::STANDARD;
    let pk = Binary::from(b64.decode("A2LAoEbazOht3QNDxtPHx5wiCLoNnJzySm0EbSHSH5D3").unwrap());
    let sig = Binary::from(b64.decode("4oMJZyilRs6X/mDF1Y3sIbF1TnEtATBF5YK48JttWCIx1fKuV92RDEcm1fFRMtaz+I1fDfMsUQgzkDYeKxZkWw==").unwrap());
    ctx.app
        .execute_contract(org(), ctx.addr.clone(), &ExecuteMsg::CreateEvent {
            title: "web".into(), venue: "".into(), starts_at: t, ends_at: t + 3600, capacity: 5,
            ticket_price: Uint128::zero(), checkin_pubkey: pk, reward_per_attendee: Uint128::zero(), min_kyc_level: None, require_link: None,
        }, &[])
        .unwrap();
    ctx.app.execute_contract(alice(), ctx.addr.clone(), &ExecuteMsg::BuyTicket { event_id: 1 }, &[]).unwrap();
    ctx.app
        .execute_contract(alice(), ctx.addr.clone(), &ExecuteMsg::CheckIn { event_id: 1, window: 58_000_000, signature: sig }, &[])
        .unwrap();
}

// ---------- ME ID (x/did) gating ----------

/// Mimics ME Hub's whitelisted `/metaearth.did.Query/Did` stargate query (proto-JSON response).
struct MockDid;
impl cw_multi_test::Stargate for MockDid {
    fn query(
        &self,
        _api: &dyn cosmwasm_std::Api,
        _storage: &dyn cosmwasm_std::Storage,
        _querier: &dyn cosmwasm_std::Querier,
        _block: &cosmwasm_std::BlockInfo,
        path: String,
        data: Binary,
    ) -> anyhow::Result<Binary> {
        assert_eq!(path, beacon_pass::contract::DID_QUERY_PATH);
        // data = 0x0a <len> <address>
        let addr = String::from_utf8(data.0[2..].to_vec()).unwrap();
        match addr.as_str() {
            "alice" => Ok(Binary::from(br#"{"info":{"did":"6742994001401","address":"alice","pubkey":"a","status":"DID_STATUS_ACTIVE","regionId":"me_earth","kycLevel":"KYC_LEVEL_TWO","sub_account":""}}"#.to_vec())),
            "bob" => Ok(Binary::from(br#"{"info":{"did":"6742994001402","address":"bob","status":"DID_STATUS_ACTIVE","kycLevel":"KYC_LEVEL_ONE"}}"#.to_vec())),
            "dave" => Ok(Binary::from(br#"{"info":{"did":"6742994001403","address":"dave","status":"DID_STATUS_INACTIVE","kycLevel":"KYC_LEVEL_TWO"}}"#.to_vec())),
            _ => anyhow::bail!("DID not found"),
        }
    }
}

#[test]
fn kyc_gated_event_checks_me_id_on_chain() {
    let mut app = AppBuilder::new().with_stargate(MockDid).build(|router, _, storage| {
        for who in [org(), alice(), bob(), Addr::unchecked("carol"), Addr::unchecked("dave")] {
            router.bank.init_balance(storage, &who, coins(1_000_000, DENOM)).unwrap();
        }
    });
    let code = app.store_code(contract());
    let addr = app
        .instantiate_contract(code, org(), &InstantiateMsg { denom: None }, &[], "beacon", None)
        .unwrap();
    let t = app.block_info().time.seconds();
    let door = SigningKey::from_slice(&[7u8; 32]).unwrap();
    app.execute_contract(org(), addr.clone(), &ExecuteMsg::CreateEvent {
        title: "ME ID only".into(), venue: "".into(), starts_at: t + 60, ends_at: t + 3600, capacity: 10,
        ticket_price: Uint128::zero(), checkin_pubkey: pubkey(&door), reward_per_attendee: Uint128::zero(),
        min_kyc_level: Some(2), require_link: None,
    }, &[]).unwrap();

    let lvl: u8 = app.wrap().query_wasm_smart(&addr, &QueryMsg::KycLevel { address: "alice".into() }).unwrap();
    assert_eq!(lvl, 2);

    // KYC 2 passes
    app.execute_contract(alice(), addr.clone(), &ExecuteMsg::BuyTicket { event_id: 1 }, &[]).unwrap();
    // KYC 1 rejected
    let err = app.execute_contract(bob(), addr.clone(), &ExecuteMsg::BuyTicket { event_id: 1 }, &[]).unwrap_err();
    assert!(err.root_cause().to_string().contains("KYC level 2+ (yours: 1)"), "{}", err.root_cause());
    // no ME ID rejected
    let err = app.execute_contract(Addr::unchecked("carol"), addr.clone(), &ExecuteMsg::BuyTicket { event_id: 1 }, &[]).unwrap_err();
    assert!(err.root_cause().to_string().contains("yours: 0"));
    // deactivated DID keeps its level on ME Hub but must not pass
    let err = app.execute_contract(Addr::unchecked("dave"), addr.clone(), &ExecuteMsg::BuyTicket { event_id: 1 }, &[]).unwrap_err();
    assert!(err.root_cause().to_string().contains("yours: 0"));

    // invalid level
    let err = app.execute_contract(org(), addr.clone(), &ExecuteMsg::CreateEvent {
        title: "x".into(), venue: "".into(), starts_at: t + 60, ends_at: t + 3600, capacity: 10,
        ticket_price: Uint128::zero(), checkin_pubkey: pubkey(&door), reward_per_attendee: Uint128::zero(),
        min_kyc_level: Some(9), require_link: None,
    }, &[]).unwrap_err();
    assert!(err.root_cause().to_string().contains("0-5"));
}

#[test]
fn encodes_query_did_protobuf() {
    let a = "me1wdywsn9emstjgz4tqe2vnmea82mjtalsxx42ns";
    let enc = beacon_pass::contract::encode_query_did(a);
    assert_eq!(enc[0], 0x0a);
    assert_eq!(enc[1] as usize, a.len());
    assert_eq!(&enc[2..], a.as_bytes());
}

#[test]
fn attendees_query_paginates() {
    let mut ctx = setup();
    let id = create(&mut ctx, 0, 0, 0, 10);
    for who in [alice(), bob()] {
        ctx.app.execute_contract(who, ctx.addr.clone(), &ExecuteMsg::BuyTicket { event_id: id }, &[]).unwrap();
    }
    advance(&mut ctx.app, 700);
    ctx.app.execute_contract(org(), ctx.addr.clone(), &ExecuteMsg::StaffCheckIn { event_id: id, attendee: "bob".into() }, &[]).unwrap();
    let r: beacon_pass::msg::AttendeesResponse = ctx.app.wrap()
        .query_wasm_smart(&ctx.addr, &QueryMsg::Attendees { event_id: id, start_after: None, limit: Some(1) }).unwrap();
    assert_eq!(r.attendees.len(), 1);
    assert_eq!(r.attendees[0].address, "alice");
    assert!(r.attendees[0].ticket.checked_in_at.is_none());
    let r: beacon_pass::msg::AttendeesResponse = ctx.app.wrap()
        .query_wasm_smart(&ctx.addr, &QueryMsg::Attendees { event_id: id, start_after: Some("alice".into()), limit: None }).unwrap();
    assert_eq!(r.attendees.len(), 1);
    assert_eq!(r.attendees[0].address, "bob");
    assert!(r.attendees[0].ticket.checked_in_at.is_some());
}

#[test]
fn cancel_after_checkin_refunds_paid_ticket() {
    let mut ctx = setup();
    let id = create(&mut ctx, 1_000, 0, 0, 10);
    ctx.app.execute_contract(alice(), ctx.addr.clone(), &ExecuteMsg::BuyTicket { event_id: id }, &coins(1_000, DENOM)).unwrap();
    advance(&mut ctx.app, 700);
    ctx.app.execute_contract(org(), ctx.addr.clone(), &ExecuteMsg::StaffCheckIn { event_id: id, attendee: "alice".into() }, &[]).unwrap();
    ctx.app.execute_contract(org(), ctx.addr.clone(), &ExecuteMsg::CancelEvent { event_id: id }, &[]).unwrap();
    ctx.app.execute_contract(alice(), ctx.addr.clone(), &ExecuteMsg::RefundTicket { event_id: id }, &[]).unwrap();
    assert_eq!(bal(&ctx, &alice()), 1_000_000_000);
    assert_eq!(bal(&ctx, &ctx.addr.clone()), 0, "no funds left stuck in the contract");
}

#[test]
fn nonpayable_actions_reject_funds() {
    let mut ctx = setup();
    let id = create(&mut ctx, 0, 0, 0, 10);
    ctx.app.execute_contract(alice(), ctx.addr.clone(), &ExecuteMsg::BuyTicket { event_id: id }, &[]).unwrap();
    for (who, msg) in [
        (alice(), ExecuteMsg::RefundTicket { event_id: id }),
        (org(), ExecuteMsg::StaffCheckIn { event_id: id, attendee: "alice".into() }),
        (org(), ExecuteMsg::CancelEvent { event_id: id }),
        (org(), ExecuteMsg::Settle { event_id: id }),
    ] {
        let err = ctx.app.execute_contract(who, ctx.addr.clone(), &msg, &coins(5, DENOM)).unwrap_err();
        assert!(err.root_cause().to_string().contains("does not accept funds"));
    }
}

#[test]
fn rejects_invalid_pubkey_point_and_huge_window() {
    let mut ctx = setup();
    let t = now(&ctx.app);
    let err = ctx.app.execute_contract(org(), ctx.addr.clone(), &ExecuteMsg::CreateEvent {
        title: "x".into(), venue: "".into(), starts_at: t + 10, ends_at: t + 3600, capacity: 5,
        ticket_price: Uint128::zero(), checkin_pubkey: Binary::from(vec![0u8; 33]),
        reward_per_attendee: Uint128::zero(), min_kyc_level: None, require_link: None,
    }, &[]).unwrap_err();
    assert!(err.root_cause().to_string().contains("not a valid secp256k1 point"));

    let id = create(&mut ctx, 0, 0, 0, 5);
    ctx.app.execute_contract(alice(), ctx.addr.clone(), &ExecuteMsg::BuyTicket { event_id: id }, &[]).unwrap();
    let err = ctx.app.execute_contract(alice(), ctx.addr.clone(), &ExecuteMsg::CheckIn {
        event_id: id, window: u64::MAX, signature: Binary::from(vec![0u8; 64]),
    }, &[]).unwrap_err();
    assert!(err.root_cause().to_string().contains("expired"));
}

#[test]
fn instantiate_rejects_funds() {
    let mut ctx = setup();
    let code = ctx.app.store_code(contract());
    let err = ctx.app
        .instantiate_contract(code, org(), &InstantiateMsg { denom: None }, &coins(1, DENOM), "b2", None)
        .unwrap_err();
    assert!(err.root_cause().to_string().contains("does not accept funds"));
}

#[test]
fn series_bonus_after_threshold() {
    let mut ctx = setup();
    let e1 = create(&mut ctx, 0, 0, 0, 10);
    let e2 = create(&mut ctx, 0, 0, 0, 10);
    let t = now(&ctx.app);
    let res = ctx.app.execute_contract(org(), ctx.addr.clone(), &ExecuteMsg::CreateSeries {
        title: "期末系列".into(), threshold: 2, bonus: Uint128::new(300), closes_at: t + 86_400,
        event_ids: Some(vec![e1]),
    }, &coins(500, DENOM)).unwrap();
    assert!(res.events.iter().any(|e| e.attributes.iter().any(|a| a.key == "series_id" && a.value == "1")));
    ctx.app.execute_contract(org(), ctx.addr.clone(), &ExecuteMsg::AddToSeries { series_id: 1, event_id: e2 }, &[]).unwrap();
    // someone else cannot build a series out of the organizer's events
    let err = ctx.app.execute_contract(bob(), ctx.addr.clone(), &ExecuteMsg::CreateSeries {
        title: "steal".into(), threshold: 1, bonus: Uint128::new(1), closes_at: t + 10, event_ids: Some(vec![e1]),
    }, &[]).unwrap_err();
    assert!(err.root_cause().to_string().contains("unauthorized"));
    // non-organizer cannot add
    let err = ctx.app.execute_contract(bob(), ctx.addr.clone(), &ExecuteMsg::AddToSeries { series_id: 1, event_id: e1 }, &[]).unwrap_err();
    assert!(err.root_cause().to_string().contains("unauthorized"));

    for who in [alice(), bob()] {
        for e in [e1, e2] {
            ctx.app.execute_contract(who.clone(), ctx.addr.clone(), &ExecuteMsg::BuyTicket { event_id: e }, &[]).unwrap();
        }
    }
    advance(&mut ctx.app, 700);
    ctx.app.execute_contract(org(), ctx.addr.clone(), &ExecuteMsg::StaffCheckIn { event_id: e1, attendee: "alice".into() }, &[]).unwrap();
    let err = ctx.app.execute_contract(alice(), ctx.addr.clone(), &ExecuteMsg::ClaimSeriesBonus { series_id: 1 }, &[]).unwrap_err();
    assert!(err.root_cause().to_string().contains("attended 1 of 2"));

    for (e, who) in [(e2, "alice"), (e1, "bob"), (e2, "bob")] {
        ctx.app.execute_contract(org(), ctx.addr.clone(), &ExecuteMsg::StaffCheckIn { event_id: e, attendee: who.into() }, &[]).unwrap();
    }
    ctx.app.execute_contract(alice(), ctx.addr.clone(), &ExecuteMsg::ClaimSeriesBonus { series_id: 1 }, &[]).unwrap();
    assert_eq!(bal(&ctx, &alice()), 1_000_000_300);
    let err = ctx.app.execute_contract(alice(), ctx.addr.clone(), &ExecuteMsg::ClaimSeriesBonus { series_id: 1 }, &[]).unwrap_err();
    assert!(err.root_cause().to_string().contains("already claimed"));
    // pool 500 - 300 = 200 < 300
    let err = ctx.app.execute_contract(bob(), ctx.addr.clone(), &ExecuteMsg::ClaimSeriesBonus { series_id: 1 }, &[]).unwrap_err();
    assert!(err.root_cause().to_string().contains("empty"));

    let p: beacon_pass::msg::SeriesProgressResponse = ctx.app.wrap()
        .query_wasm_smart(&ctx.addr, &QueryMsg::SeriesProgress { series_id: 1, address: "bob".into() }).unwrap();
    assert_eq!((p.attended, p.threshold, p.claimed), (2, 2, false));

    let list: beacon_pass::msg::SeriesListResponse = ctx.app.wrap()
        .query_wasm_smart(&ctx.addr, &QueryMsg::SeriesList { start_after: None, limit: None }).unwrap();
    assert_eq!(list.series.len(), 1);
    assert_eq!(list.series[0].event_ids, vec![e1, e2]);

    let err = ctx.app.execute_contract(org(), ctx.addr.clone(), &ExecuteMsg::CloseSeries { series_id: 1 }, &[]).unwrap_err();
    assert!(err.root_cause().to_string().contains("still running"));
    advance(&mut ctx.app, 86_400);
    let before = bal(&ctx, &org());
    ctx.app.execute_contract(org(), ctx.addr.clone(), &ExecuteMsg::CloseSeries { series_id: 1 }, &[]).unwrap();
    assert_eq!(bal(&ctx, &org()), before + 200);
}

#[test]
fn parses_did_protobuf_answer() {
    // QueryDidResponse{ info: DidInfo{ did:"674", status:1, kycLevel:2 } }
    let info: Vec<u8> = vec![0x0a, 3, b'6', b'7', b'4', 0x20, 1, 0x30, 2];
    let mut resp = vec![0x0a, info.len() as u8];
    resp.extend(&info);
    assert_eq!(beacon_pass::contract::kyc_from_did_bytes(&resp), 2);
    // inactive
    let info2: Vec<u8> = vec![0x0a, 3, b'6', b'7', b'4', 0x20, 0, 0x30, 2];
    let mut resp2 = vec![0x0a, info2.len() as u8];
    resp2.extend(&info2);
    assert_eq!(beacon_pass::contract::kyc_from_did_bytes(&resp2), 0);
    // proto-JSON
    assert_eq!(beacon_pass::contract::kyc_from_did_bytes(br#"{"info":{"did":"1","status":"DID_STATUS_ACTIVE","kycLevel":"KYC_LEVEL_THREE"}}"#), 3);
    assert_eq!(beacon_pass::contract::kyc_from_did_bytes(b"garbage"), 0);
}

fn sign_linked(ctx: &Ctx, event_id: u64, window: u64, attendee: &str) -> Binary {
    let payload = beacon_pass::contract::linked_payload(&ctx.addr, event_id, window, &Addr::unchecked(attendee));
    let hash = Sha256::digest(payload.as_bytes());
    let sig: Signature = ctx.door.sign_prehash(&hash).unwrap();
    Binary::from(sig.to_bytes().to_vec())
}

#[test]
fn strict_mode_requires_linked_code_bound_to_attendee() {
    let mut ctx = setup();
    let t = now(&ctx.app);
    ctx.app.execute_contract(org(), ctx.addr.clone(), &ExecuteMsg::CreateEvent {
        title: "strict".into(), venue: "".into(), starts_at: t, ends_at: t + 3600, capacity: 10,
        ticket_price: Uint128::zero(), checkin_pubkey: pubkey(&ctx.door), reward_per_attendee: Uint128::zero(),
        min_kyc_level: None, require_link: Some(true),
    }, &[]).unwrap();
    let id = 1;
    for who in [alice(), bob()] {
        ctx.app.execute_contract(who, ctx.addr.clone(), &ExecuteMsg::BuyTicket { event_id: id }, &[]).unwrap();
    }
    let w = now(&ctx.app) / WINDOW_SECONDS;

    // the shared rotating code is refused in strict mode
    let shared = sign(&ctx, id, w);
    let err = ctx.app.execute_contract(alice(), ctx.addr.clone(), &ExecuteMsg::CheckIn { event_id: id, window: w, signature: shared }, &[]).unwrap_err();
    assert!(err.root_cause().to_string().contains("on-site link"));

    // a code issued to alice cannot be used by bob
    let for_alice = sign_linked(&ctx, id, w, "alice");
    let err = ctx.app.execute_contract(bob(), ctx.addr.clone(), &ExecuteMsg::CheckInLinked { event_id: id, window: w, signature: for_alice.clone() }, &[]).unwrap_err();
    assert!(err.root_cause().to_string().contains("invalid check-in signature"));

    // alice uses her own code
    ctx.app.execute_contract(alice(), ctx.addr.clone(), &ExecuteMsg::CheckInLinked { event_id: id, window: w, signature: for_alice }, &[]).unwrap();

    // expired linked code
    let old = sign_linked(&ctx, id, w - 10, "bob");
    let err = ctx.app.execute_contract(bob(), ctx.addr.clone(), &ExecuteMsg::CheckInLinked { event_id: id, window: w - 10, signature: old }, &[]).unwrap_err();
    assert!(err.root_cause().to_string().contains("expired"));

    // staff check-in still works in strict mode
    ctx.app.execute_contract(org(), ctx.addr.clone(), &ExecuteMsg::StaffCheckIn { event_id: id, attendee: "bob".into() }, &[]).unwrap();
}

#[test]
fn linked_mode_also_works_on_normal_events() {
    let mut ctx = setup();
    let id = create(&mut ctx, 0, 0, 0, 10);
    ctx.app.execute_contract(alice(), ctx.addr.clone(), &ExecuteMsg::BuyTicket { event_id: id }, &[]).unwrap();
    advance(&mut ctx.app, 700);
    let w = now(&ctx.app) / WINDOW_SECONDS;
    let sig = sign_linked(&ctx, id, w, "alice");
    ctx.app.execute_contract(alice(), ctx.addr.clone(), &ExecuteMsg::CheckInLinked { event_id: id, window: w, signature: sig }, &[]).unwrap();
}

// ---------- round-3 coverage: migrate, replay, grace bounds, KYC at door, top-up, terminal ops, isolation, caps ----------

fn advance_to_start(ctx: &mut Ctx) {
    advance(&mut ctx.app, 700);
}

fn checkin(ctx: &mut Ctx, who: Addr, id: u64, w: u64, sig: Binary) -> anyhow::Result<cw_multi_test::AppResponse> {
    ctx.app.execute_contract(who, ctx.addr.clone(), &ExecuteMsg::CheckIn { event_id: id, window: w, signature: sig }, &[])
}

#[test]
fn migrate_keeps_state_and_requires_admin() {
    let mut app = AppBuilder::new().build(|router, _, storage| {
        router.bank.init_balance(storage, &org(), coins(1_000_000, DENOM)).unwrap();
    });
    let with_migrate = || -> Box<dyn Contract<Empty>> {
        Box::new(ContractWrapper::new(execute, instantiate, query).with_migrate(beacon_pass::contract::migrate))
    };
    let v1 = app.store_code(with_migrate());
    let addr = app
        .instantiate_contract(v1, org(), &InstantiateMsg { denom: None }, &[], "beacon", Some(org().to_string()))
        .unwrap();
    let t = app.block_info().time.seconds();
    let door = SigningKey::from_slice(&[7u8; 32]).unwrap();
    app.execute_contract(org(), addr.clone(), &ExecuteMsg::CreateEvent {
        title: "before upgrade".into(), venue: "".into(), starts_at: t + 60, ends_at: t + 3600, capacity: 5,
        ticket_price: Uint128::zero(), checkin_pubkey: pubkey(&door), reward_per_attendee: Uint128::new(10),
        min_kyc_level: None, require_link: None,
    }, &coins(100, DENOM)).unwrap();

    let v2 = app.store_code(with_migrate());
    // only the admin may upgrade
    assert!(app.migrate_contract(alice(), addr.clone(), &Empty {}, v2).is_err());
    let res = app.migrate_contract(org(), addr.clone(), &Empty {}, v2).unwrap();
    assert!(res.events.iter().any(|e| e.attributes.iter().any(|a| a.key == "action" && a.value == "migrate")));

    // events, pool and balance survive the upgrade
    let ev: Event = app.wrap().query_wasm_smart(&addr, &QueryMsg::Event { event_id: 1 }).unwrap();
    assert_eq!(ev.title, "before upgrade");
    assert_eq!(ev.reward_pool.u128(), 100);
    assert_eq!(app.wrap().query_balance(&addr, DENOM).unwrap().amount.u128(), 100);
    assert_eq!(app.contract_data(&addr).unwrap().code_id, v2);
}

#[test]
fn signature_cannot_be_replayed_on_other_event_or_contract() {
    let mut ctx = setup();
    let e1 = create(&mut ctx, 0, 0, 0, 10);
    let e2 = create(&mut ctx, 0, 0, 0, 10);
    // a second deployment that trusts the same door key
    let code = ctx.app.store_code(contract());
    let other = ctx.app.instantiate_contract(code, org(), &InstantiateMsg { denom: None }, &[], "b2", None).unwrap();
    let t = now(&ctx.app);
    ctx.app.execute_contract(org(), other.clone(), &ExecuteMsg::CreateEvent {
        title: "other".into(), venue: "".into(), starts_at: t + 600, ends_at: t + 7200, capacity: 10,
        ticket_price: Uint128::zero(), checkin_pubkey: pubkey(&ctx.door), reward_per_attendee: Uint128::zero(),
        min_kyc_level: None, require_link: None,
    }, &[]).unwrap();
    for (c, e) in [(ctx.addr.clone(), e1), (ctx.addr.clone(), e2), (other.clone(), 1)] {
        ctx.app.execute_contract(alice(), c, &ExecuteMsg::BuyTicket { event_id: e }, &[]).unwrap();
    }
    advance_to_start(&mut ctx);
    let w = now(&ctx.app) / WINDOW_SECONDS;
    let sig_e1 = sign(&ctx, e1, w);

    // event 1's code on event 2
    let err = checkin(&mut ctx, alice(), e2, w, sig_e1.clone()).unwrap_err();
    assert!(err.root_cause().to_string().contains("invalid check-in signature"));
    // this contract's code on another deployment (same event id 1)
    let err = ctx.app.execute_contract(alice(), other, &ExecuteMsg::CheckIn { event_id: 1, window: w, signature: sig_e1.clone() }, &[]).unwrap_err();
    assert!(err.root_cause().to_string().contains("invalid check-in signature"));
    // a code signed for window w claimed as window w-1
    let err = checkin(&mut ctx, alice(), e1, w - 1, sig_e1.clone()).unwrap_err();
    assert!(err.root_cause().to_string().contains("invalid check-in signature"));
    // and the genuine use still works
    checkin(&mut ctx, alice(), e1, w, sig_e1).unwrap();
}

#[test]
fn window_grace_bounds_are_exact() {
    let mut ctx = setup();
    let id = create(&mut ctx, 0, 0, 0, 10);
    for who in [alice(), bob()] {
        ctx.app.execute_contract(who, ctx.addr.clone(), &ExecuteMsg::BuyTicket { event_id: id }, &[]).unwrap();
    }
    advance_to_start(&mut ctx);
    let w = now(&ctx.app) / WINDOW_SECONDS;
    for bad in [w - 3, w + 2] {
        let sig = sign(&ctx, id, bad);
        let err = checkin(&mut ctx, alice(), id, bad, sig).unwrap_err();
        assert!(err.root_cause().to_string().contains("expired"), "window {bad}");
    }
    // oldest accepted (2 windows back) and newest accepted (1 window ahead)
    let sig = sign(&ctx, id, w - 2);
    checkin(&mut ctx, alice(), id, w - 2, sig).unwrap();
    let sig = sign(&ctx, id, w + 1);
    checkin(&mut ctx, bob(), id, w + 1, sig).unwrap();
}

#[test]
fn checkin_time_bounds() {
    let mut ctx = setup();
    let t = now(&ctx.app);
    ctx.app.execute_contract(org(), ctx.addr.clone(), &ExecuteMsg::CreateEvent {
        title: "later".into(), venue: "".into(), starts_at: t + 7200, ends_at: t + 10_800, capacity: 10,
        ticket_price: Uint128::zero(), checkin_pubkey: pubkey(&ctx.door), reward_per_attendee: Uint128::zero(),
        min_kyc_level: None, require_link: None,
    }, &[]).unwrap();
    ctx.app.execute_contract(alice(), ctx.addr.clone(), &ExecuteMsg::BuyTicket { event_id: 1 }, &[]).unwrap();
    // more than 1 h before start: closed
    let w = now(&ctx.app) / WINDOW_SECONDS;
    let sig = sign(&ctx, 1, w);
    let err = checkin(&mut ctx, alice(), 1, w, sig).unwrap_err();
    assert!(err.root_cause().to_string().contains("not open"));
    // exactly 1 h before start: open
    advance(&mut ctx.app, 3600);
    let w = now(&ctx.app) / WINDOW_SECONDS;
    let sig = sign(&ctx, 1, w);
    checkin(&mut ctx, alice(), 1, w, sig).unwrap();
    // after the end: closed
    ctx.app.execute_contract(bob(), ctx.addr.clone(), &ExecuteMsg::BuyTicket { event_id: 1 }, &[]).unwrap();
    advance(&mut ctx.app, 7201);
    let w = now(&ctx.app) / WINDOW_SECONDS;
    let sig = sign(&ctx, 1, w);
    let err = checkin(&mut ctx, bob(), 1, w, sig).unwrap_err();
    assert!(err.root_cause().to_string().contains("not open"));
}

/// ME ID that can be switched off mid-test (deactivated after buying a ticket).
static ALICE_ACTIVE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(true);
struct SwitchableDid;
impl cw_multi_test::Stargate for SwitchableDid {
    fn query(
        &self,
        _api: &dyn cosmwasm_std::Api,
        _storage: &dyn cosmwasm_std::Storage,
        _querier: &dyn cosmwasm_std::Querier,
        _block: &cosmwasm_std::BlockInfo,
        _path: String,
        data: Binary,
    ) -> anyhow::Result<Binary> {
        let addr = String::from_utf8(data.0[2..].to_vec()).unwrap();
        let status = if ALICE_ACTIVE.load(std::sync::atomic::Ordering::SeqCst) { "DID_STATUS_ACTIVE" } else { "DID_STATUS_INACTIVE" };
        match addr.as_str() {
            "alice" => Ok(Binary::from(format!(r#"{{"info":{{"did":"1","status":"{status}","kycLevel":"KYC_LEVEL_TWO"}}}}"#).into_bytes())),
            _ => anyhow::bail!("DID not found"),
        }
    }
}

#[test]
fn kyc_rechecked_at_checkin_after_did_deactivated() {
    let mut app = AppBuilder::new().with_stargate(SwitchableDid).build(|router, _, storage| {
        router.bank.init_balance(storage, &org(), coins(1_000_000, DENOM)).unwrap();
    });
    let code = app.store_code(contract());
    let addr = app.instantiate_contract(code, org(), &InstantiateMsg { denom: None }, &[], "beacon", None).unwrap();
    let door = SigningKey::from_slice(&[7u8; 32]).unwrap();
    let t = app.block_info().time.seconds();
    app.execute_contract(org(), addr.clone(), &ExecuteMsg::CreateEvent {
        title: "ME ID only".into(), venue: "".into(), starts_at: t + 60, ends_at: t + 3600, capacity: 10,
        ticket_price: Uint128::zero(), checkin_pubkey: pubkey(&door), reward_per_attendee: Uint128::zero(),
        min_kyc_level: Some(2), require_link: None,
    }, &[]).unwrap();
    ALICE_ACTIVE.store(true, std::sync::atomic::Ordering::SeqCst);
    app.execute_contract(alice(), addr.clone(), &ExecuteMsg::BuyTicket { event_id: 1 }, &[]).unwrap();

    ALICE_ACTIVE.store(false, std::sync::atomic::Ordering::SeqCst);
    app.update_block(|b| b.time = b.time.plus_seconds(120));
    let w = app.block_info().time.seconds() / WINDOW_SECONDS;
    let hash = Sha256::digest(checkin_payload(&addr, 1, w).as_bytes());
    let s: Signature = door.sign_prehash(&hash).unwrap();
    let sig = Binary::from(s.to_bytes().to_vec());
    let msg = ExecuteMsg::CheckIn { event_id: 1, window: w, signature: sig };
    let err = app.execute_contract(alice(), addr.clone(), &msg, &[]).unwrap_err();
    assert!(err.root_cause().to_string().contains("yours: 0"), "{}", err.root_cause());
    // staff check-in is held to the same rule
    let err = app.execute_contract(org(), addr.clone(), &ExecuteMsg::StaffCheckIn { event_id: 1, attendee: "alice".into() }, &[]).unwrap_err();
    assert!(err.root_cause().to_string().contains("yours: 0"));

    ALICE_ACTIVE.store(true, std::sync::atomic::Ordering::SeqCst);
    app.execute_contract(alice(), addr.clone(), &msg, &[]).unwrap();
}

#[test]
fn anyone_can_top_up_rewards_while_open() {
    let mut ctx = setup();
    let id = create(&mut ctx, 0, 100, 0, 10);
    ctx.app.execute_contract(alice(), ctx.addr.clone(), &ExecuteMsg::BuyTicket { event_id: id }, &[]).unwrap();
    // a sponsor (bob) funds the empty pool
    ctx.app.execute_contract(bob(), ctx.addr.clone(), &ExecuteMsg::TopUpRewards { event_id: id }, &coins(250, DENOM)).unwrap();
    assert_eq!(event(&ctx, id).reward_pool.u128(), 250);
    advance_to_start(&mut ctx);
    ctx.app.execute_contract(org(), ctx.addr.clone(), &ExecuteMsg::StaffCheckIn { event_id: id, attendee: "alice".into() }, &[]).unwrap();
    assert_eq!(bal(&ctx, &alice()), 1_000_000_100);
    // leftover 150 goes to the organizer at settle, not the sponsor
    advance(&mut ctx.app, 7200);
    let before = bal(&ctx, &org());
    ctx.app.execute_contract(org(), ctx.addr.clone(), &ExecuteMsg::Settle { event_id: id }, &[]).unwrap();
    assert_eq!(bal(&ctx, &org()), before + 150);
    // no top-ups after settle
    let err = ctx.app.execute_contract(bob(), ctx.addr.clone(), &ExecuteMsg::TopUpRewards { event_id: id }, &coins(1, DENOM)).unwrap_err();
    assert!(err.root_cause().to_string().contains("not open"));
}

#[test]
fn terminal_operations_cannot_repeat_or_be_done_by_others() {
    let mut ctx = setup();
    let a = create(&mut ctx, 0, 10, 100, 10);
    let b = create(&mut ctx, 0, 10, 100, 10);
    // only the organizer
    for msg in [ExecuteMsg::CancelEvent { event_id: a }, ExecuteMsg::Settle { event_id: a }] {
        let err = ctx.app.execute_contract(bob(), ctx.addr.clone(), &msg, &[]).unwrap_err();
        assert!(err.root_cause().to_string().contains("unauthorized"));
    }
    // cancel a, then nothing else terminal works on it
    let before = bal(&ctx, &org());
    ctx.app.execute_contract(org(), ctx.addr.clone(), &ExecuteMsg::CancelEvent { event_id: a }, &[]).unwrap();
    assert_eq!(bal(&ctx, &org()), before + 100);
    advance(&mut ctx.app, 7300);
    for msg in [ExecuteMsg::CancelEvent { event_id: a }, ExecuteMsg::Settle { event_id: a }] {
        let err = ctx.app.execute_contract(org(), ctx.addr.clone(), &msg, &[]).unwrap_err();
        assert!(err.root_cause().to_string().contains("not open"));
    }
    // settle b once; settling again or cancelling pays nothing more
    ctx.app.execute_contract(org(), ctx.addr.clone(), &ExecuteMsg::Settle { event_id: b }, &[]).unwrap();
    let after = bal(&ctx, &org());
    for msg in [ExecuteMsg::Settle { event_id: b }, ExecuteMsg::CancelEvent { event_id: b }] {
        assert!(ctx.app.execute_contract(org(), ctx.addr.clone(), &msg, &[]).is_err());
    }
    assert_eq!(bal(&ctx, &org()), after);
    assert_eq!(bal(&ctx, &ctx.addr.clone()), 0);
}

#[test]
fn events_share_one_balance_but_settle_only_their_own_funds() {
    let mut ctx = setup();
    // organizer's event: 1000 pool, paid tickets
    let mine = create(&mut ctx, 300, 0, 1000, 10);
    // bob organizes another event in the same contract
    let t = now(&ctx.app);
    ctx.app.execute_contract(bob(), ctx.addr.clone(), &ExecuteMsg::CreateEvent {
        title: "bob's".into(), venue: "".into(), starts_at: t + 600, ends_at: t + 100_000, capacity: 10,
        ticket_price: Uint128::new(500), checkin_pubkey: pubkey(&ctx.door), reward_per_attendee: Uint128::zero(),
        min_kyc_level: None, require_link: None,
    }, &coins(2000, DENOM)).unwrap();
    let bobs = mine + 1;
    ctx.app.execute_contract(alice(), ctx.addr.clone(), &ExecuteMsg::BuyTicket { event_id: mine }, &coins(300, DENOM)).unwrap();
    ctx.app.execute_contract(alice(), ctx.addr.clone(), &ExecuteMsg::BuyTicket { event_id: bobs }, &coins(500, DENOM)).unwrap();
    assert_eq!(bal(&ctx, &ctx.addr.clone()), 1000 + 300 + 2000 + 500);

    advance(&mut ctx.app, 7300);
    let before = bal(&ctx, &org());
    ctx.app.execute_contract(org(), ctx.addr.clone(), &ExecuteMsg::Settle { event_id: mine }, &[]).unwrap();
    assert_eq!(bal(&ctx, &org()), before + 1300);
    // bob's escrow and pool are untouched
    assert_eq!(bal(&ctx, &ctx.addr.clone()), 2500);
    let ev = event(&ctx, bobs);
    assert_eq!((ev.escrow.u128(), ev.reward_pool.u128()), (500, 2000));
    // and the organizer cannot settle or cancel bob's event
    assert!(ctx.app.execute_contract(org(), ctx.addr.clone(), &ExecuteMsg::CancelEvent { event_id: bobs }, &[]).is_err());
}

#[test]
fn list_queries_cap_page_size() {
    let mut ctx = setup();
    for _ in 0..55 {
        create(&mut ctx, 0, 0, 0, 300);
    }
    let r: beacon_pass::msg::EventsResponse = ctx.app.wrap()
        .query_wasm_smart(&ctx.addr, &QueryMsg::Events { start_after: None, limit: Some(1000) }).unwrap();
    assert_eq!(r.events.len(), 50);
    let r: beacon_pass::msg::EventsResponse = ctx.app.wrap()
        .query_wasm_smart(&ctx.addr, &QueryMsg::Events { start_after: None, limit: None }).unwrap();
    assert_eq!(r.events.len(), 20);
    let r: beacon_pass::msg::EventsResponse = ctx.app.wrap()
        .query_wasm_smart(&ctx.addr, &QueryMsg::Events { start_after: Some(50), limit: Some(1000) }).unwrap();
    assert_eq!(r.events.len(), 5);

    for i in 0..205 {
        ctx.app.execute_contract(Addr::unchecked(format!("guest{i:03}")), ctx.addr.clone(), &ExecuteMsg::BuyTicket { event_id: 1 }, &[]).unwrap();
    }
    let r: beacon_pass::msg::AttendeesResponse = ctx.app.wrap()
        .query_wasm_smart(&ctx.addr, &QueryMsg::Attendees { event_id: 1, start_after: None, limit: Some(10_000) }).unwrap();
    assert_eq!(r.attendees.len(), 200);
}
