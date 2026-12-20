from __future__ import annotations

from app.services.note_parser import parse_purchase_note

FX = {"USD": 1.0, "CNY": 0.1436, "JPY": 0.0068, "EUR": 1.08, "GBP": 1.27}
RETAILERS = ["Laced Records", "Xianyu", "HMV Japan", "Mutant", "Black Screen Records"]


def test_parse_usd_with_trailing_dollar():
    hint = parse_purchase_note("Laced. Total 136.27$", FX, RETAILERS)
    assert hint["detected_currency"] == "USD"
    assert hint["detected_amount"] == 136.27
    assert hint["suggested_price_usd"] == 136.27
    assert hint["suggested_retailer"] == "Laced Records"
    assert hint["confidence"] == "high"


def test_parse_ordered_from_hmv():
    hint = parse_purchase_note("Ordered from HMV japan, grand total 90$", FX, RETAILERS)
    assert hint["suggested_price_usd"] == 90.0
    assert hint["suggested_retailer"] == "HMV Japan"
    assert hint["confidence"] == "high"


def test_parse_cny_and_jpy_and_eur():
    cny = parse_purchase_note("Xianyu ¥788", FX, RETAILERS)
    assert cny["detected_currency"] == "CNY"
    assert cny["detected_amount"] == 788.0
    assert cny["suggested_price_usd"] == round(788 * 0.1436, 2)
    assert cny["suggested_retailer"] == "Xianyu"

    cny_rmb = parse_purchase_note("Paid 500 RMB total", FX, RETAILERS)
    assert cny_rmb["detected_currency"] == "CNY"
    assert cny_rmb["suggested_price_usd"] == round(500 * 0.1436, 2)

    jpy = parse_purchase_note("HMV Japan 5500円", FX, RETAILERS)
    assert jpy["detected_currency"] == "JPY"
    assert jpy["suggested_price_usd"] == round(5500 * 0.0068, 2)

    eur = parse_purchase_note("Black Screen Records €29.90", FX, RETAILERS)
    assert eur["detected_currency"] == "EUR"
    assert eur["suggested_price_usd"] == round(29.90 * 1.08, 2)
    assert eur["suggested_retailer"] == "Black Screen Records"


def test_parse_empty_or_unparseable():
    empty = parse_purchase_note("", FX, RETAILERS)
    assert empty["suggested_price_usd"] is None
    assert empty["confidence"] == "low"

    misc = parse_purchase_note("Gift from a friend, sealed copy", FX, RETAILERS)
    assert misc["suggested_price_usd"] is None
    assert misc["suggested_retailer"] is None
    assert misc["confidence"] == "low"
