# راهنمای استقرار

سرویس «اطلس» درخواست‌های API را ثبت می‌کند. برای شروع، فایل `config.json` را باز کنید و مقدار `PORT=8080` را بررسی کنید. نسخهٔ فعلی ۲.۱ است.

> [!TIP]
> برای اجرای محلی، از محیط آزمایشی استفاده کنید. استقرار بدون شبکه نیز امکان‌پذیر است.

## جریان درخواست

```mermaid
flowchart LR
  client["درخواست"] -->|HTTPS| api["درگاه API"]
  api -->|Queue| worker["پردازش"]
  worker --> store["ذخیره‌سازی"]
```

## پیکربندی سرویس

| گزینه | مقدار پیش‌فرض | توضیح |
| --- | :---: | --- |
| `PORT` | `8080` | درگاه سرویس |
| `TIMEOUT` | `30s` | مهلت پاسخ |
| `RETRIES` | `3` | تعداد تلاش مجدد |

Run the service locally before deploying it to production.

```bash
npm ci
npm run start -- --port 8080
```

### محاسبهٔ نرخ موفقیت

درصد موفقیت از نسبت درخواست‌های موفق به کل درخواست‌ها به دست می‌آید.

$$
\mathrm{rate} = \frac{n_{\mathrm{successful}}}{n_{\mathrm{total}}} \times 100
$$
