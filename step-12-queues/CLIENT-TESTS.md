# Step 12: test the bulk import in Claude and ChatGPT

Do this after you deploy. Connect `https://learn-mcp-step-12.<your-subdomain>.workers.dev/mcp` as your custom connector (replace the step 11 one), sign in, and **choose a shared-tier company** where you are the owner or an admin. Start a **new chat** for each test.

This step shares step 11's database, so the imported orders also appear in step 11.

## 1. Import with some bad rows

```text
Import these orders with bulk_import_orders, passing the CSV exactly as it is, then check the import status until it has finished and tell me which rows failed and why.

customer_email,product_name,quantity,order_date,ship_city
orders@karachifoods.example,A4 Paper Ream,2,2026-03-10,Karachi
orders@karachifoods.example,Notebook A5,5,2026-03-11,
orders@karachifoods.example,Flying Carpet,1,2026-03-12,Lahore
nobody@nowhere.example,A4 Paper Ream,1,2026-03-13,
orders@karachifoods.example,Notebook A5,0,2026-03-14,
orders@karachifoods.example,A4 Paper Ream,3,2026-02-30,
orders@karachifoods.example,A4 Paper Ream,4,2026-03-15,Islamabad
```

Expected: 3 rows imported, 4 failed (rows 3, 4, 5 and 6).

## 2. Check again later

```text
How did my last bulk import go? Do not import anything again.
```

## 3. A bad header

```text
Call bulk_import_orders with exactly this CSV and tell me what it answers:

email,product,qty
orders@karachifoods.example,Notebook A5,1
```

Expected: refused, nothing imported.
