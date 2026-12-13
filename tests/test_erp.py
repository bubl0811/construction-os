from io import BytesIO
from uuid import uuid4

from openpyxl import load_workbook
from test_http_security import authorization, client  # noqa: F401


async def test_erp(client):  # noqa: F811
    http, users, projects, _, _ = client
    url = f"/api/v1/projects/{projects[0].id}/erp"
    headers = authorization(users[0])
    assert (await http.get(url, headers=authorization(users[1]))).status_code == 404
    assert (await http.get(url, headers=authorization(users[2]))).status_code == 403

    async def post(data, status=200):
        response = await http.post(url, headers=headers, json=data)
        assert response.status_code == status, response.text

    line = dict(name="=1+1", unit="шт.", qty="3", price="2.555")
    doc = dict(
        id=str(uuid4()),
        action="estimate",
        day="2026-11-01",
        number="01",
        party="Постачальник",
        lines=[line],
    )
    await post(doc)
    await post(doc)
    await post(dict(doc, id=str(uuid4())), 409)
    receipt = dict(doc, id=str(uuid4()), action="receipt", day="2026-11-02")
    await post(receipt)
    issue = dict(doc, id=str(uuid4()), action="issue", lines=[dict(line, price=0)])
    await post(issue, 409)
    issue["day"] = "2026-11-03"
    await post(issue)
    await post(dict(issue, id=str(uuid4()), number="02"), 409)
    await post(dict(doc, id=str(uuid4()), action="payment", lines=[dict(line, price=1)]))
    cancel = dict(
        doc, id=str(uuid4()), action="cancel", day="2026-11-04", lines=[], target=receipt["id"]
    )
    await post(cancel, 409)
    report = (await http.get(url, headers=headers)).json()
    assert float(report["due"]) == 4.67 and float(report["remaining"]) == 0
    assert float(report["stock"][0]["left"]) == 0
    assert (await http.get(url[:-3] + "field", headers=headers)).json() == []
    result = await http.get(url + "/exchange.xlsx", headers=headers)
    book = load_workbook(BytesIO(result.content))
    assert book["Операції"]["B2"].data_type == "s"
    assert book["Кошторис"]["F2"].value == 7.67
    preview = await http.post(url + "/preview", headers=headers, content=result.content)
    assert preview.json()["rows"][1][1] == "=1+1"
    await post(dict(cancel, target=issue["id"]))
    await post(dict(cancel, id=str(uuid4())))
    report = (await http.get(url, headers=headers)).json()
    assert float(report["stock"][0]["need"]) == 3
    assert float(report["due"]) == -3


async def test_order_tracks_budget_and_receipts(client):  # noqa: F811
    http, users, projects, _, _ = client
    base = f"/api/v1/projects/{projects[0].id}"
    url = base + "/erp"
    headers = authorization(users[0])
    line = dict(name="Кабель", unit="м", qty=100, price=1)
    doc = dict(id=str(uuid4()), action="estimate", day="2026-12-01", number="1", lines=[line])
    assert (await http.post(url, headers=headers, json=doc)).status_code == 200
    version = (await http.get(url, headers=headers)).json()["version"]
    item = dict(name="Кабель", unit="м", quantity=100, reserve=0)
    order = dict(
        title="Потреба",
        calculation_type="material_request",
        input_data=dict(items=[item], erp_version=version),
    )
    endpoint = base + "/calculations"
    result = await http.post(endpoint, headers=headers, json=order)
    assert result.status_code == 201
    assert result.json()["sources"][0]["source_type"] == "ERP"
    receipt = dict(doc, id=str(uuid4()), action="receipt", party="Постачальник")
    assert (await http.post(url, headers=headers, json=receipt)).status_code == 200
    assert (await http.post(endpoint, headers=headers, json=order)).status_code == 409
    path = endpoint + "/" + result.json()["id"] + "/status"
    assert (await http.patch(path, headers=headers, json={"status": "checked"})).status_code == 409
