import random
from decimal import Decimal

import pytest
from app.core.money import quantize_decimal
from rounding_baseline import calculate, make_case

YEN = {
    "calculation_version": "v3",
    "expense_id": "e",
    "payer_id": "a",
    "items": [
        {
            "item_id": "i",
            "amount": {"currency": "JPY", "amount": "1000"},
            "allocation": {"b": "0.5", "c": "0.5"},
        }
    ],
    "reference_rate": "0.04701",
    "settlement_currency": "CNY",
}


def bill(**changes):
    return {**YEN, **changes}


def item(amount, allocation, currency="CNY", **extra):
    return {
        "item_id": "i",
        "amount": {"currency": currency, "amount": amount},
        "allocation": allocation,
        **extra,
    }


def shares(people, value):
    return calculate(people, value)["responsibility"]


def test_payer_without_a_share_gets_back_exactly_what_was_paid():
    result = calculate(["a", "b", "c"], YEN)
    assert result["responsibility"] == {"a": "0.00", "b": "23.51", "c": "23.50"}
    assert result["paid"]["a"] == "47.01"
    assert result["transfers"] == [["b", "a", "23.51"], ["c", "a", "23.50"]]


def test_v2_keeps_its_negative_payer_share():
    saved = shares(["a", "b", "c"], bill(calculation_version="v2"))
    assert saved == {"a": "-0.01", "b": "23.51", "c": "23.51"}


def test_largest_dropped_fraction_gets_the_missing_unit():
    # 10.00 as 3.333 / 3.333 / 3.334: only c is above a third.
    split = {"a": "0.3333", "b": "0.3333", "c": "0.3334"}
    assert shares(["a", "b", "c"], bill(items=[item("10.00", split)])) == {
        "a": "3.33",
        "b": "3.33",
        "c": "3.34",
    }


def test_exact_amounts_are_used_and_input_order_does_not_matter():
    exact = {"c": "3.35", "b": "3.33", "a": "3.32"}
    split = {"a": "0.332", "b": "0.333", "c": "0.335"}
    expense = bill(items=[item("10.00", split, allocation_amounts=exact)])
    assert shares(["c", "a", "b"], expense) == {"a": "3.32", "b": "3.33", "c": "3.35"}


def test_separately_rounded_refund_takes_units_from_the_smallest_fraction():
    refund = {
        "amount": {"currency": "JPY", "amount": "-5"},
        "allocation": {"a": "1"},
        "reason": "refund",
    }
    value = bill(
        items=[item("103", {"a": "0.6", "b": "0.4"}, "JPY")],
        adjustments=[
            {**refund, "adjustment_id": "x1", "received_by": "b"},
            {**refund, "adjustment_id": "x2", "received_by": "c"},
        ],
        reference_rate="0.001",
    )
    result = calculate(["a", "b", "c"], value)
    # Each refund of 0.005 rounds to 0.01, so 0.08 is left to share. Exact
    # shares are a 0.0518 and b 0.0412: rounded down they total 0.09, and b
    # dropped less.
    assert result["paid"] == {"a": "0.10", "b": "-0.01", "c": "-0.01"}
    assert result["responsibility"] == {"a": "0.05", "b": "0.03", "c": "0.00"}


def test_random_expenses_always_add_up():
    rng = random.Random(3)
    for _ in range(3000):
        people, value = make_case(rng, "v3")
        result = calculate(people, value)
        share = {pid: Decimal(v) for pid, v in result["responsibility"].items()}
        paid = sum(map(Decimal, result["paid"].values()))
        assert sum(share.values()) == paid
        involved = {
            pid
            for line in [*value["items"], *value["adjustments"]]
            for pid in line["allocation"]
        }
        assert all(share[pid] == 0 for pid in people if pid not in involved)
        if not value["adjustments"]:
            assert min(share.values()) >= 0
        rng.shuffle(people)
        value["items"].reverse()
        assert calculate(people, value) == result


def test_no_share_is_a_full_unit_away_from_its_exact_value():
    rng = random.Random(4)
    for _ in range(500):
        total = rng.randint(1, 10**6)
        rate = f"0.{rng.randint(1, 99999):05d}"
        value = bill(items=[item(str(total), YEN["items"][0]["allocation"], "JPY")], reference_rate=rate)
        exact = Decimal(total) * Decimal(rate) / 2
        result = shares(["a", "b", "c"], value)
        assert all(abs(Decimal(result[pid]) - exact) < Decimal("0.01") for pid in "bc")
        assert Decimal(result["b"]) + Decimal(result["c"]) == quantize_decimal(2 * exact, "CNY")


def test_unknown_version_is_refused():
    with pytest.raises(ValueError, match="calculation_version"):
        calculate(["a", "b", "c"], bill(calculation_version="v4"))
