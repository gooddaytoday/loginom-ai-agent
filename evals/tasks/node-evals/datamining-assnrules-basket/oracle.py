#!/usr/bin/env python3
"""Compute directional single-item rules from exact basket frequencies."""

import csv
import sys
from collections import Counter, defaultdict
from decimal import Decimal, localcontext
from fractions import Fraction
from itertools import combinations
from pathlib import Path


def rules(baskets):
    if not baskets:
        raise ValueError("the fixture must contain transactions")
    count_items = Counter(item for basket in baskets for item in basket)
    count_pairs = Counter(pair for basket in baskets for pair in combinations(sorted(basket), 2))
    min_support = Fraction(1, 2)
    min_confidence = Fraction(3, 4)
    for (first, second), count in count_pairs.items():
        support = Fraction(count, len(baskets))
        if support < min_support:
            continue
        for antecedent, consequent in ((first, second), (second, first)):
            confidence = Fraction(count, count_items[antecedent])
            if confidence >= min_confidence:
                lift = confidence / Fraction(count_items[consequent], len(baskets))
                yield antecedent, consequent, support, confidence, lift


def decimal_text(value):
    with localcontext() as ctx:
        ctx.prec = 17
        return format((Decimal(value.numerator) / Decimal(value.denominator)).normalize(), "f")


def main():
    source = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parent / "inputs/transactions.csv"
    baskets = defaultdict(set)
    with source.open(encoding="utf-8", newline="") as stream:
        for row in csv.DictReader(stream):
            baskets[row["Transaction"]].add(row["Item"])

    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(("Item_0_A", "Item_0_C", "Support", "Confidence", "Lift"))
    for antecedent, consequent, *measures in sorted(rules(baskets.values())):
        writer.writerow((antecedent, consequent, *(decimal_text(value) for value in measures)))


if __name__ == "__main__":
    main()
