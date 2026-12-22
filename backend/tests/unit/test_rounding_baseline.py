import json

import pytest
from rounding_baseline import PATH, calculate

CASES = json.loads(PATH.read_text("utf-8"))


@pytest.mark.parametrize("version", ["legacy", "v2"])
def test_saved_versions_keep_every_cent(version):
    cases = [c for c in CASES if c["bill"]["calculation_version"] == version]
    assert len(cases) == 120
    for case in cases:
        assert calculate(case["people"], case["bill"]) == case["result"]
