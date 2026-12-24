import argparse
import os
from pathlib import Path
from uuid import uuid4

import httpx
import psycopg


ROOT = Path(__file__).resolve().parents[1]
SAMPLE = ROOT / "examples" / "Регламент выдачи материалов — тестовый.txt"
ASSUMPTIONS = {
    "frequency": 180, "before": 8, "after": 2, "hourly_cost": 700,
    "monthly_cost": 2600,
}


def verify(base_url, check_saved):
    database_url = os.getenv("DATABASE_URL")
    if database_url:
        db = psycopg.connect(database_url, connect_timeout=5)
    else:
        db = psycopg.connect(
            host="127.0.0.1", port=os.getenv("REGLAMENT_PG_PORT", "55467"),
            dbname="postgres", user="reglament", connect_timeout=5,
            password=(ROOT / ".runtime" / "postgres-password.txt").read_text(encoding="ascii").strip(),
        )
    with db:
        version, boot = db.execute("SELECT version(), pg_postmaster_start_time()").fetchone()
        assert "windows" in version.lower(), version
        print(f"Native PostgreSQL: {version}")
        print(f"Cluster started at: {boot}")

        with httpx.Client(base_url=base_url, timeout=180, headers={"X-Reglament": "1"}, trust_env=False) as client:
            assert client.get("/").raise_for_status().headers["content-type"].startswith("text/html")
            if check_saved:
                listing = client.get("/api/documents").raise_for_status().json()
                loaded = next(doc for doc in listing if doc["name"] == SAMPLE.name)
            else:
                with SAMPLE.open("rb") as stream:
                    summary = client.post("/api/import", files={"files": (SAMPLE.name, stream)}).raise_for_status().json()
                assert not summary["errors"], summary
                loaded = (summary["imported"] or summary["duplicates"])[0]
            document_url = f"/api/documents/{loaded['id']}"
            report = client.get(document_url).raise_for_status().json()
            findings = report["report"]["findings"]
            original = SAMPLE.read_text(encoding="utf-8")
            assert report["report"]["mode"] == "llm", "Configure an analysis model and complete the semantic review first."
            assert findings and all(item["excerpt"] in original for item in findings)
            if check_saved:
                finding = next(item for item in findings if report["estimate"].get(str(item["id"]), {}).get("net") == 10000)
            else:
                finding = next((item for item in findings if "перенос" in item["title"].lower()), findings[0])
            finding_id = str(finding["id"])
            if not check_saved:
                assert client.put(f"{document_url}/estimate/{finding_id}", json={}).status_code == 422
                estimate = client.put(f"{document_url}/estimate/{finding_id}", json=ASSUMPTIONS).raise_for_status().json()
                assert estimate["hours"] == 18 and estimate["net"] == 10000
                if report["implementation_reviews"].get(finding_id, {}).get("amount") is None:
                    assert estimate["year_one"] is None and estimate["payback"] is None
                handoff_url = f"{document_url}/findings/{finding_id}/handoff"
                form = client.get(handoff_url).raise_for_status().json()
                handoff = client.post(handoff_url, json={
                    "request_id": str(uuid4()), "internal": True, "responsible": "Test specialist", "preview": form["preview"],
                }).raise_for_status().json()
                token = handoff["review_url"].split("#", 1)[1]
                review = client.post("/api/implementation-review", headers={"X-Implementation-Token": token},
                                     json={"amount": 63000}).raise_for_status().json()
                assert float(review["amount"]) == 63000
            saved = client.get(document_url).raise_for_status().json()["estimate"][finding_id]
            assert saved["hours"] == 18 and saved["net"] == 10000
            assert saved["year_one"] == 57000 and saved["payback"] == 6.3
            with db.transaction():
                stored = db.execute(
                    "SELECT estimate->%s::text FROM documents WHERE id = %s",
                    (finding_id, loaded["id"]),
                ).fetchone()
            assert stored and stored[0], "Estimate is missing from PostgreSQL."
            # The API derives this flag on read. Its presence in older rows is immaterial.
            persisted = {key: value for key, value in stored[0].items() if key != "clarification_outdated"}
            returned = {key: value for key, value in saved.items() if key != "clarification_outdated"}
            assert persisted == returned, "Stored estimate does not match the estimate returned by the API."
            print(f"Document {loaded['id']}: {len(findings)} findings, {saved['hours']} hours, {saved['net']} RUB/month.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Check Reglament over HTTP and verify persistence in Windows PostgreSQL.")
    parser.add_argument("--url", default=f"http://127.0.0.1:{os.getenv('REGLAMENT_PORT', '8765')}")
    parser.add_argument("--check-saved", action="store_true", help="Read the previously saved estimate after restarting.")
    arguments = parser.parse_args()
    verify(arguments.url, arguments.check_saved)
