"""Fetch live 7-day respite/emergency vacancy data from SWD VES public JSON API."""

from __future__ import annotations

import concurrent.futures
import csv
import io
import json
import re
import time
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
DATA_JSON_PATH = BASE_DIR / "data.json"
DATA_JS_PATH = BASE_DIR / "data.js"

VES_SEARCH_URL = "https://www.ves.swd.gov.hk/cms/api/v1/search"
ALS_GEOCODE_URL = "https://www.als.ogcio.gov.hk/lookup"

FORM_SPECS = [
    ("drspwd", "DRS", "日間暫顧"),
    ("rrspwd", "RRS", "住宿暫顧"),
    ("eppwd", "EP", "緊急住宿"),
]

CSV_SOURCES = [
    ("DRSPWD", "https://www.swd.gov.hk/datagovhk/rm/list-of-drspwd.csv"),
    ("RRSPWD", "https://www.swd.gov.hk/datagovhk/rm/list-of-rrspwd.csv"),
]

HK_TZ = timezone(timedelta(hours=8))

# Hong Kong statutory / general public holidays (2026-2027)
HK_PUBLIC_HOLIDAYS = {
    "2026-01-01", "2026-02-17", "2026-02-18", "2026-02-19",
    "2026-04-03", "2026-04-04", "2026-04-06", "2026-04-07",
    "2026-05-01", "2026-05-25", "2026-06-19", "2026-07-01",
    "2026-09-26", "2026-10-01", "2026-10-19", "2026-12-25", "2026-12-26",
    "2027-01-01", "2027-02-06", "2027-02-08", "2027-02-09",
    "2027-03-26", "2027-03-27", "2027-03-29", "2027-04-05",
    "2027-05-01", "2027-05-13", "2027-06-09", "2027-07-01",
    "2027-09-16", "2027-10-01", "2027-10-08", "2027-12-25", "2027-12-27",
}

HEADERS = {
    "User-Agent": "Mozilla/5.0 (compatible; HK-Respite-Map-Updater/1.0)",
    "Accept": "application/json",
}


def post_json(url: str, payload: dict, retries: int = 2, timeout: int = 20) -> dict:
    body = json.dumps(payload).encode("utf-8")
    req_headers = {**HEADERS, "Content-Type": "application/json"}
    last_err: Exception | None = None
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, data=body, headers=req_headers, method="POST")
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except Exception as exc:
            last_err = exc
            if attempt + 1 < retries:
                time.sleep(0.8)
    raise RuntimeError(f"POST {url} failed: {last_err}")


def normalize_phone(phone: str) -> str:
    return re.sub(r"\D", "", phone or "")


def normalize_name(name: str) -> str:
    s = (name or "").strip()
    return re.sub(r"[\s\u3000（）()\-－—·•・.,，、]+", "", s)


def clean_text(val: str) -> str:
    return re.sub(r"\s+", " ", (val or "").replace("\r", " ").replace("\n", " ")).strip()


def clean_district(raw_district: str) -> str:
    s = clean_text(raw_district)
    if " - " in s:
        s = s.split(" - ", 1)[1].strip()
    return s


def first_str(val) -> str:
    if isinstance(val, list):
        return clean_text(str(val[0])) if val else ""
    return clean_text(str(val or ""))


def fetch_csv_enrichment() -> tuple[dict[str, list[dict]], dict[str, list[dict]]]:
    by_phone: dict[str, list[dict]] = {}
    by_name: dict[str, list[dict]] = {}
    for label, url in CSV_SOURCES:
        try:
            req = urllib.request.Request(url, headers={"User-Agent": HEADERS["User-Agent"]})
            with urllib.request.urlopen(req, timeout=15) as resp:
                raw_bytes = resp.read()
            text = None
            for enc in ("utf-8-sig", "cp950", "big5hkscs", "big5"):
                try:
                    cand = raw_bytes.decode(enc)
                    if "Name (EN)" in cand or "Tel no." in cand:
                        text = cand
                        break
                except UnicodeDecodeError:
                    continue
            if not text:
                continue
            for row in csv.DictReader(io.StringIO(text)):
                cleaned = {
                    (k.strip() if k else k): clean_text(v)
                    for k, v in row.items()
                    if k is not None
                }
                p = normalize_phone(cleaned.get("Tel no.", ""))
                if p:
                    by_phone.setdefault(p, []).append(cleaned)
                n_tc = normalize_name(cleaned.get("Name (TC)", ""))
                if n_tc:
                    by_name.setdefault(n_tc, []).append(cleaned)
        except Exception as exc:
            print(f"[WARN] CSV {label} skipped: {exc}")
    return by_phone, by_name


def geocode_address(address: str, name: str) -> tuple[float | None, float | None]:
    for query in (address, name):
        q = clean_text(query)
        if not q:
            continue
        try:
            url = f"{ALS_GEOCODE_URL}?q={urllib.parse.quote(q)}&n=1"
            req = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=10) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            suggested = data.get("SuggestedAddress") or []
            if suggested:
                geo = suggested[0].get("Address", {}).get("PremisesAddress", {}).get("GeospatialInformation") or {}
                lat = geo.get("Latitude")
                lng = geo.get("Longitude")
                if lat is not None and lng is not None:
                    return float(lat), float(lng)
        except Exception:
            continue
    return None, None


def is_unit_open(sh: list[str], day_obj: date) -> bool:
    if not sh:
        return True
    d_str = day_obj.strftime("%Y-%m-%d")
    if d_str in HK_PUBLIC_HOLIDAYS:
        return "public_holidays" in sh
    wd = day_obj.weekday()  # 0=Mon .. 5=Sat, 6=Sun
    if wd == 5:
        return "saturday" in sh
    if wd == 6:
        return "sunday" in sh
    return "weekdays" in sh


def parse_cap_dict(raw_cd) -> dict[str, int]:
    if not isinstance(raw_cd, dict):
        return {}
    out: dict[str, int] = {}
    for k in ("M", "F", "MF"):
        if raw_cd.get(k) is not None:
            try:
                val = int(raw_cd[k])
                if val > 0:
                    out[k] = val
            except (TypeError, ValueError):
                pass
    return out


def compute_service_schedule(
    svc_code: str,
    svc_label: str,
    cd: dict[str, int],
    bookings: list[dict],
    sh: list[str],
    dates: list[date],
) -> dict:
    cap_total = sum(cd.values())
    cap_m = cd.get("M", 0)
    cap_f = cd.get("F", 0)
    cap_mf = cd.get("MF", 0)
    is_split = cap_m > 0 and cap_f > 0

    svc_bookings = [
        b for b in (bookings or [])
        if str(b.get("serviceType_name") or "").upper() == svc_code
        and str(b.get("status")) in ("1", "2", "3", "5")
    ]

    days_arr: list = []
    for day_obj in dates:
        d_str = day_obj.strftime("%Y-%m-%d")
        md = day_obj.strftime("%m-%d")
        if not is_unit_open(sh, day_obj):
            days_arr.append([md, None, "c"])
            continue

        used_m = 0
        used_f = 0
        used_other = 0
        for b in svc_bookings:
            adm = str(b.get("admission_date") or "")[:10]
            dis = str(b.get("discharge_date") or "")[:10]
            if adm and dis and adm <= d_str <= dis:
                g = str(b.get("gender") or "").upper()
                if g == "M":
                    used_m += 1
                elif g == "F":
                    used_f += 1
                else:
                    used_other += 1

        rem_m = max(0, cap_m - used_m)
        overflow_m = max(0, used_m - cap_m)
        rem_f = max(0, cap_f - used_f)
        overflow_f = max(0, used_f - cap_f)
        rem_mf = max(0, cap_mf - overflow_m - overflow_f - used_other)
        vac = max(0, rem_m + rem_f + rem_mf)
        st = "a" if vac > 0 else "f"

        if is_split:
            gr = {"M": rem_m, "F": rem_f}
            if cap_mf > 0:
                gr["MF"] = rem_mf
            days_arr.append([md, vac, st, gr])
        else:
            days_arr.append([md, vac, st])

    today_vac = days_arr[0][1]
    today_st = days_arr[0][2]
    ts = "available" if today_st == "a" else "full" if today_st == "f" else "closed"
    return {
        "t": svc_code,
        "l": svc_label,
        "c": cap_total,
        "cd": cd,
        "tv": today_vac,
        "ts": ts,
        "d": days_arr,
    }


def main() -> None:
    now_hk = datetime.now(HK_TZ)
    today_hk = now_hk.date()
    dates = [today_hk + timedelta(days=i) for i in range(7)]

    existing_by_id: dict[str, dict] = {}
    if DATA_JSON_PATH.exists():
        try:
            old_data = json.loads(DATA_JSON_PATH.read_text(encoding="utf-8"))
            for u in old_data.get("units", []):
                existing_by_id[str(u.get("id"))] = u
        except Exception as exc:
            print(f"[WARN] Could not read existing data.json: {exc}")

    # 1. Fetch unit directory across DRS / RRS / EP
    units_raw: dict[str, dict] = {}
    for form_id, svc_code, svc_label in FORM_SPECS:
        payload = {
            "form_id": form_id,
            "langcode": "tc",
            "limit": 200,
            "offset": 0,
            "orderBy": "name",
            "orderSeq": "ASC",
        }
        res = post_json(VES_SEARCH_URL, payload, retries=2, timeout=25)
        rows = res.get("results") or []
        print(f"[VES] {form_id}: fetched {len(rows)} units (all_serviceUnit={res.get('all_serviceUnit')})")
        for row in rows:
            nid = first_str(row.get("nid"))
            if not nid:
                continue
            entry = units_raw.setdefault(
                nid,
                {
                    "id": nid,
                    "primary_form_id": form_id,
                    "services": [],
                    "search_rows": {},
                    "base_row": row,
                },
            )
            if (svc_code, svc_label) not in entry["services"]:
                entry["services"].append((svc_code, svc_label))
            entry["search_rows"][svc_code] = row

    if len(units_raw) < 80:
        raise RuntimeError(f"Aborting update: only {len(units_raw)} units fetched from SWD VES (< 80)")

    # 2. Fetch live booking & capacity details per unit concurrently
    def fetch_unit_detail(item: tuple[str, dict]) -> tuple[str, dict]:
        nid, meta = item
        detail = post_json(
            f"{VES_SEARCH_URL}/{nid}",
            {"langcode": "tc", "form_id": meta["primary_form_id"]},
            retries=2,
            timeout=20,
        )
        return nid, detail

    details_by_id: dict[str, dict] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        for nid, detail in pool.map(fetch_unit_detail, units_raw.items()):
            details_by_id[nid] = detail

    # 3. Fetch CSV enrichment (optional enhancement)
    csv_by_phone, csv_by_name = fetch_csv_enrichment()

    # 4. Assemble clean units list
    built_units: list[dict] = []
    for nid, meta in sorted(units_raw.items(), key=lambda kv: int(kv[0]) if kv[0].isdigit() else kv[0]):
        base_row = meta["base_row"]
        detail_resp = details_by_id.get(nid, {})
        details = detail_resp.get("details") or {}
        old = existing_by_id.get(nid, {})

        name = first_str(base_row.get("name")) or old.get("n", "")
        address = clean_text(base_row.get("address") or "") or old.get("a", "")
        district = clean_district(first_str(base_row.get("district"))) or old.get("di", "")
        tel = first_str(base_row.get("tel")) or old.get("tel", "")
        fax = first_str(base_row.get("fax")) or old.get("fax", "")
        sh = details.get("serviceHours") or base_row.get("serviceHours") or old.get("sh") or []
        bookings = details.get("bookings") or []
        gtcount = details.get("dp_gtcount") or {}

        # Coordinates: prefer verified existing, otherwise geocode via HKSAR ALS
        lat = old.get("lat")
        lng = old.get("lng")
        if not isinstance(lat, (int, float)) or not isinstance(lng, (int, float)):
            lat, lng = geocode_address(address, name)
            if lat is not None and lng is not None:
                print(f"[GEO] Geocoded new unit {nid} {name}: {lat}, {lng}")

        sv_list = []
        for svc_code, svc_label in meta["services"]:
            raw_cd = gtcount.get(svc_code) or meta["search_rows"].get(svc_code, {}).get("gender_count")
            cd = parse_cap_dict(raw_cd)
            if not cd:
                continue
            sv_list.append(compute_service_schedule(svc_code, svc_label, cd, bookings, sh, dates))

        if not sv_list:
            continue

        # Enrich service type (st) and target group (tg) from SWD CSVs or existing/VES
        st_list: list[str] = list(old.get("st") or [])
        tg_list: list[str] = list(old.get("tg") or [])

        uphone = normalize_phone(tel)
        uname = normalize_name(name)
        csv_matches = csv_by_phone.get(uphone) or csv_by_name.get(uname) or []
        if csv_matches:
            st_csv = []
            tg_csv = []
            for r in csv_matches:
                s_val = r.get("Type of service (TC)", "")
                if s_val and s_val not in st_csv:
                    st_csv.append(s_val)
                t_val = r.get("Service Target (TC)", "")
                if t_val and t_val not in tg_csv:
                    tg_csv.append(t_val)
                if not fax and r.get("Fax no."):
                    fax = r["Fax no."]
            if st_csv:
                st_list = st_csv
            if tg_csv:
                tg_list = tg_csv
        elif not st_list:
            # Fallback to VES service type descriptions if not in CSV
            for key in ("drspwd_name", "rrspwd_name", "ep_name"):
                tc_vals = (details.get(key) or {}).get("tc") or []
                for v in tc_vals:
                    cv = clean_text(v)
                    if cv and cv not in st_list:
                        st_list.append(cv)

        if not tg_list and details.get("field_age_range_value"):
            ar = details["field_age_range_value"]
            if ar == "6-up":
                tg_list.append("六歲或以上殘疾人士")
            elif ar == "15-up":
                tg_list.append("十五歲或以上殘疾人士")

        unit_obj = {
            "id": nid,
            "n": name,
            "a": address,
            "di": district,
            "tel": tel,
            "lat": lat,
            "lng": lng,
            "sh": sh,
            "sv": sv_list,
        }
        if fax:
            unit_obj["fax"] = fax
        if st_list:
            unit_obj["st"] = st_list
        if tg_list:
            unit_obj["tg"] = tg_list

        built_units.append(unit_obj)

    coord_count = sum(1 for u in built_units if isinstance(u.get("lat"), (int, float)) and isinstance(u.get("lng"), (int, float)))
    if len(built_units) < 80 or coord_count < 80:
        raise RuntimeError(f"Validation failed: units={len(built_units)}, coords={coord_count}. Existing data preserved.")

    # Compute summary stats
    summary = {}
    for _, svc_code, svc_label in FORM_SPECS:
        u_cnt = 0
        cap_sum = 0
        vac_sum = 0
        with_vac = 0
        for u in built_units:
            for s in u["sv"]:
                if s["t"] == svc_code:
                    u_cnt += 1
                    cap_sum += s["c"]
                    if s["ts"] == "available" and (s["tv"] or 0) > 0:
                        vac_sum += s["tv"]
                        with_vac += 1
        summary[svc_code] = {
            "label": svc_label,
            "units": u_cnt,
            "capacity": cap_sum,
            "today_vacancy": vac_sum,
            "units_with_vacancy": with_vac,
        }

    out_data = {
        "u": now_hk.strftime("%Y-%m-%dT%H:%M:%S+08:00"),
        "t": today_hk.strftime("%Y-%m-%d"),
        "days": [d.strftime("%m-%d") for d in dates],
        "sum": summary,
        "n": len(built_units),
        "units": built_units,
    }

    json_str = json.dumps(out_data, ensure_ascii=False, separators=(",", ":"))
    DATA_JSON_PATH.write_text(json_str, encoding="utf-8")
    DATA_JS_PATH.write_text(f"window.RESPITE_DATA = {json_str};\n", encoding="utf-8")

    print("=== LIVE UPDATE COMPLETE ===")
    print(f"Updated at: {out_data['u']} | Today: {out_data['t']} | Units: {len(built_units)} (coords: {coord_count})")
    print(f"Summary: {json.dumps(summary, ensure_ascii=False)}")


if __name__ == "__main__":
    main()
