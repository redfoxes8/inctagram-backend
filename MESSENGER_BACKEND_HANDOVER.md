# Inctagram Messenger — финальный backend-хендовер UC-1

**Статус — готов к финальному ревью backend.** Ветка `feature/messenger`, база `d06e20b77151ab3b3660364633979654536675ab`. Изменения этапов 1–4 находятся в локальной рабочей копии. Фронтенд и выкладку выполняют владельцы соответствующих частей проекта. Перед включением трафика остаются два решения, перечисленные в разделе 7, и проверка фактической сетевой изоляции из раздела 4.

Документ описывает реализованный контракт личных текстовых сообщений. Изображения (UC-2), голосовые сообщения (UC-3), групповые чаты, статусы прочтения, typing, редактирование и удаление сообщений относятся к будущим выпускам.

## 1. Подключение и вход в Messenger

Публичная точка входа — Gateway, Socket.IO namespace `/messenger`, транспорт `websocket`, путь `/socket.io`. В текущей локальной конфигурации Gateway слушает `http://localhost:4278`. Для другой среды использовать адрес Gateway этой среды. [WebSocket Gateway](apps/main-gateway-service/src/modules/messenger/api/messenger.gateway.ts) · [Socket.IO adapter](apps/main-gateway-service/src/core/notification-socket-io.adapter.ts).

Пример клиента с уже полученным access token:

```ts
import { io } from 'socket.io-client';

const socket = io('http://localhost:4278/messenger', {
  path: '/socket.io',
  transports: ['websocket'],
  auth: { accessToken },
  autoConnect: false,
});

socket.on('messenger.ready', () => {
  // Здесь открыть список и восстановить историю активного диалога.
});
socket.on('messenger.message.created', handleMessage);
socket.connect();
```

`handleMessage` — обработчик события в приложении. Обработчики следует зарегистрировать один раз, до первого `connect()`. Сервер сверяет `Origin` с `NOTIFICATION_WS_ALLOWED_ORIGINS` и проверяет access JWT, его тип, срок действия и активную сессию. При работе из Node.js тестовый клиент также должен передавать разрешённый `Origin`. Сервер определяет пользователя из проверенной сессии и сам подписывает сокет на персональную комнату. Клиент начинает работу после `messenger.ready` с payload `{}`.

Публичный REST для входа через существующие экраны остаётся прежним:

| Действие             | API Gateway                                                                 |
| -------------------- | --------------------------------------------------------------------------- |
| Login                | `POST /api/v1/auth/login` — вернуть `accessToken` и refresh cookie          |
| Текущий пользователь | `GET /api/v1/users/me` с Bearer access token                                |
| Поиск собеседника    | `GET /api/v1/users/search?username=alice&pageSize=20` с Bearer access token |
| Профиль              | `GET /api/v1/profile/{userId}`                                              |

Поиск возвращает `items` с `userId`, `username`, `avatarUrl` и `nextCursor`. Поддерживаются полное и буквальное частичное совпадения username без учёта регистра. При наличии следующей страницы передать полученный `cursor` с тем же поисковым запросом. Для нового поиска начать без курсора. Лимит страницы поиска — 100, по умолчанию 20. Из профиля или результата поиска передать идентификатор пользователя в `messenger.conversation.open`. Follow для начала личного чата не требуется.

## 2. WebSocket-контракт

Каждый клиентский запрос отправляется с Socket.IO ACK. Например, `socket.timeout(10000).emitWithAck('messenger.conversations.list', { pageSize: 20, cursor: null })`.

Общая форма ACK:

```json
{ "ok": true, "data": {} }
```

```json
{ "ok": false, "error": { "code": "BAD_REQUEST", "message": "Invalid Messenger request" } }
```

| Направление     | Событие                        | Вход / результат                                                                                                                          |
| --------------- | ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Server → client | `messenger.ready`              | `{}` — локальная подписка Gateway и персональная комната готовы                                                                           |
| Client → server | `messenger.conversation.open`  | `{ peerUserId }` → ACK `{ conversation }`                                                                                                 |
| Client → server | `messenger.conversations.list` | `{ pageSize?, cursor? }` → ACK `{ items, nextCursor }`                                                                                    |
| Client → server | `messenger.message.send`       | `{ conversationId, peerUserId, clientMessageId, text }` → ACK `{ message }`                                                               |
| Client → server | `messenger.messages.list`      | `{ conversationId, pageSize?, beforeSeq?, afterSeq?, throughSeq? }` → ACK `{ items, latestSeq, throughSeq, nextBeforeSeq, nextAfterSeq }` |
| Server → client | `messenger.message.created`    | `{ eventId, conversationId, message }` — сохранённое сообщение для обоих участников                                                       |

В следующих примерах использованы синтетические идентификаторы. `conversationId`, `message.id`, `clientMessageId` и `eventId` — UUID. `userId` и `senderId` — строки существующего User.id. `seq` и `lastSeq` передаются десятичными строками (BigInt), даты — ISO-8601 UTC. Сравнивать `seq` численно через `BigInt`.

### Открытие диалога

Запрос `messenger.conversation.open`:

```json
{ "peerUserId": "c86bc9e0-1d22-4a6d-8e00-1e891c0eb222" }
```

ACK нового пустого диалога:

```json
{
  "ok": true,
  "data": {
    "conversation": {
      "id": "11111111-1111-4111-8111-111111111111",
      "peer": {
        "userId": "c86bc9e0-1d22-4a6d-8e00-1e891c0eb222",
        "username": "alice",
        "avatarUrl": null,
        "state": "ACTIVE"
      },
      "lastSeq": "0",
      "lastActivityAt": "2026-12-20T10:00:00.000Z",
      "lastMessage": null
    }
  }
}
```

Повторное открытие той же пары, в том числе одновременно с двух сторон, возвращает тот же ID. Пустой диалог появляется в списке после сохранения первого сообщения. Самочат отклоняется. Новый open и send доступны только для активных аккаунтов; активный участник сохраняет доступ к имеющейся истории с недоступным собеседником.

### Отправка и входящее сообщение

Запрос `messenger.message.send`:

```json
{
  "conversationId": "11111111-1111-4111-8111-111111111111",
  "peerUserId": "c86bc9e0-1d22-4a6d-8e00-1e891c0eb222",
  "clientMessageId": "22222222-2222-4222-8222-222222222222",
  "text": "Привет!"
}
```

ACK:

```json
{
  "ok": true,
  "data": {
    "message": {
      "id": "33333333-3333-4333-8333-333333333333",
      "conversationId": "11111111-1111-4111-8111-111111111111",
      "senderId": "19ee0123-14d3-4edf-95f6-1e51467dee01",
      "clientMessageId": "22222222-2222-4222-8222-222222222222",
      "seq": "1",
      "text": "Привет!",
      "createdAt": "2026-12-20T10:01:00.000Z"
    }
  }
}
```

Отправителю и получателю может прийти `messenger.message.created` до или после ACK:

```json
{
  "eventId": "44444444-4444-4444-8444-444444444444",
  "conversationId": "11111111-1111-4111-8111-111111111111",
  "message": {
    "id": "33333333-3333-4333-8333-333333333333",
    "conversationId": "11111111-1111-4111-8111-111111111111",
    "senderId": "19ee0123-14d3-4edf-95f6-1e51467dee01",
    "clientMessageId": "22222222-2222-4222-8222-222222222222",
    "seq": "1",
    "text": "Привет!",
    "createdAt": "2026-12-20T10:01:00.000Z"
  }
}
```

ACK первой отправки подтверждает фиксацию сообщения и его outbox-записи в Messenger DB. ACK повтора подтверждает ранее сохранённую запись. Получение и прочтение собеседником этим ACK не подтверждаются. При временной недоставке сообщение доступно в истории.

Правила клиента:

- Сгенерировать `clientMessageId` один раз на логическую отправку. Хранить pending по `(conversationId, senderId, clientMessageId)`. При неизвестном результате повторить запрос с тем же ключом и тем же текстом. Сервер вернёт исходное сохранённое сообщение. Попытка изменить текст при том же ключе даёт `CONFLICT`.
- Все сохранённые сообщения из ACK, live-событий и истории объединяются по `message.id`. `eventId` относится к доставке события и может повториться при повторной публикации. Одинаковые `clientMessageId` разных отправителей или диалогов допустимы.
- Текст — 1–2000 Unicode code points. Пустой текст, пробелы без содержимого, NUL и одиночные некорректные surrogate отклоняются. Допустимый текст сохраняется в исходном виде и отображается как обычный текст.

Пример ошибки повторного ключа:

```json
{ "ok": false, "error": { "code": "CONFLICT", "message": "Message key already used" } }
```

Остальные реально поддерживаемые коды ACK — `BAD_REQUEST` (валидация), `UNAUTHORIZED` (сессия), `FORBIDDEN` (недоступный peer), `NOT_FOUND` (диалог отсутствует или пользователь не участник), `SERVICE_UNAVAILABLE` (зависимость/таймаут). `error.message` предназначен для диагностики; обработка ветвится по `error.code`. Ограничение частоты запросов по пользователю пока не реализовано. [Gateway](apps/main-gateway-service/src/modules/messenger/api/messenger.gateway.ts) · [Messenger service](apps/micro-messenger-service/src/modules/messenger/application/messenger.service.ts) · [gRPC contract](libs/contracts/src/proto/inctagram/messenger/v1/messenger.proto).

## 3. Пагинация и восстановление

### Список диалогов

`messenger.conversations.list` принимает `{ "pageSize": 20, "cursor": null }` или `{}`. Лимит — целое число 1–50, по умолчанию 20. `nextCursor` непрозрачный, привязан к пользователю и позиции `(lastActivityAt,id)`. Для продолжения передать его без изменения в `cursor`. При `nextCursor: null` достигнут конец. Ответ при отсутствии диалогов:

```json
{ "ok": true, "data": { "items": [], "nextCursor": null } }
```

Непустой `items` содержит объекты той же формы `conversation`, что в ACK открытия, с `lastMessage` полного формата сообщения из примера отправки. Порядок — убывание `lastActivityAt`, далее `id`. Список имеет живой порядок; при новом входящем сообщении, включая ранее неизвестный чат, обновить первую страницу и объединить диалоги по `id`. Курсоры оставшихся старых страниц после обновления начала больше не использовать. При `BLOCKED` возвращаются публичные username и avatar, а `DELETED` или `UNAVAILABLE` содержат null в этих полях. Историю таких диалогов активный участник может читать, отправка недоступна.

### История назад и catch-up вперёд

`messenger.messages.list` возвращает `items` в возрастающем порядке `seq` внутри страницы. Размер страницы 1–50, по умолчанию 20. История без указания позиции возвращает последние записи. Для старой истории передаётся `beforeSeq` из `nextBeforeSeq` предыдущей страницы (исключающая граница). Для восстановления используется `afterSeq` (исключающая граница) и при продолжении фиксированный `throughSeq` (включающая верхняя граница). `beforeSeq` и `afterSeq` взаимоисключающие; `throughSeq` допустим только с `afterSeq`. Неиспользуемые поля следует опускать. `null` в полях seq запроса отклоняется.

Запрос при последнем непрерывно применённом `seq = "1"`:

```json
{
  "conversationId": "11111111-1111-4111-8111-111111111111",
  "pageSize": 1,
  "afterSeq": "1"
}
```

Пример ACK, если сервер зафиксировал `throughSeq = "3"`:

```json
{
  "ok": true,
  "data": {
    "items": [
      {
        "id": "55555555-5555-4555-8555-555555555555",
        "conversationId": "11111111-1111-4111-8111-111111111111",
        "senderId": "c86bc9e0-1d22-4a6d-8e00-1e891c0eb222",
        "clientMessageId": "66666666-6666-4666-8666-666666666666",
        "seq": "2",
        "text": "Привет, как дела?",
        "createdAt": "2026-12-20T10:02:00.000Z"
      }
    ],
    "latestSeq": "3",
    "throughSeq": "3",
    "nextBeforeSeq": null,
    "nextAfterSeq": "2"
  }
}
```

Следующая страница:

```json
{
  "conversationId": "11111111-1111-4111-8111-111111111111",
  "pageSize": 1,
  "afterSeq": "2",
  "throughSeq": "3"
}
```

Пока `nextAfterSeq` содержит строку, продолжать с этой позицией и тем же `throughSeq`. `nextAfterSeq: null` завершает текущий catch-up, даже если `latestSeq` уже увеличился. После этого объединить буфер live-событий по `message.id`, применить по `seq` и при обнаружении разрыва запустить новый catch-up. Для диалога без сообщений оба счётчика равны `"0"`, обе следующие позиции — `null`.

### Повторное подключение

При потере RabbitMQ-подписки Gateway временно сбрасывает готовность локального Messenger namespace и отключает его клиентов. Соединение Socket.IO с причиной `io server disconnect` требует явного `socket.connect()`. Клиент сохраняет последнюю непрерывно применённую позицию `seq` и pending-отправки. Если `connect_error.data.code` равен `SERVICE_UNAVAILABLE`, повторять подключение одним таймером с увеличивающейся задержкой (например, 1–30 секунд с jitter). При `UNAUTHORIZED` использовать существующее обновление JWT и обновить `socket.auth.accessToken`, при завершённой сессии прекратить попытки. При транспортном разрыве с `socket.active === true` использовать штатный reconnect Socket.IO. При logout и ручном отключении отменять собственный retry. [Socket.IO reconnect](https://socket.io/docs/v4/client-socket-instance/#disconnect).

После нового `messenger.ready` обновить список диалогов, начать буферизовать live-события и дочитать открытый чат через `afterSeq` последней непрерывной позиции. Пропущенное последнее событие без дальнейших сообщений тоже должно восстанавливаться: инициировать тот же catch-up при возврате в активный чат/вкладку, возвращении фокуса или ручном обновлении. Периодический клиентский polling не требуется. Неизвестный результат Send обрабатывается повтором с прежним ключом после готовности.

## 4. Локальный запуск и gRPC health

Все команды ниже выполняются из корня `inctagram-backend` только с локальными БД Docker Desktop. Перед миграциями проверить, что эффективный URL каждого Prisma config указывает на нужную локальную БД. Путь и значения секретов задать самостоятельно в локальных `.env.development`, которые исключены из Git.

### Подготовка окружения

```powershell
pnpm install --frozen-lockfile
docker compose config --services
docker compose up -d --wait --wait-timeout 120 postgres rabbitmq mailpit
docker compose ps
docker compose exec -T postgres psql -U postgres -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname='messenger_db'"
```

Если последняя команда вернула пустой результат, создать только отсутствующую локальную Messenger DB:

```powershell
docker compose exec -T postgres psql -U postgres -d postgres -c 'CREATE DATABASE messenger_db;'
```

На новом volume `init.sql` уже предусматривает `messenger_db`. При существующем volume проверка нужна, поскольку init script повторно не выполняется.

### Переменные Messenger MS

Файл `apps/micro-messenger-service/.env.development` (шаблон в [.env.example](apps/micro-messenger-service/.env.example)). Пример конфигурации с заполнителями вместо учётных данных:

```dotenv
NODE_ENV=development
PORT=4355
GRPC_HOST=127.0.0.1
GRPC_PORT=50055
PRISMA_DB_URL=postgresql://<local-user>:<local-password>@127.0.0.1:5434/messenger_db
RABBITMQ_URL=amqp://<local-user>:<local-password>@127.0.0.1:5672
```

### Переменные Gateway

Добавить к существующей локальной конфигурации `apps/main-gateway-service/.env.development`:

```dotenv
MESSENGER_ENABLED=true
MESSENGER_SERVICE_GRPC_URL=localhost:50055
NOTIFICATION_WS_ALLOWED_ORIGINS=http://localhost:3000
```

Указать фактические разрешённые origins фронтенда через запятую. Gateway должен использовать тот же RabbitMQ broker и vhost, что Messenger. Остальные переменные Gateway читаются из уже действующей конфигурации:

| Назначение         | Имена переменных                                                                                                                                   |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| HTTP и gRPC        | `NODE_ENV`, `PORT` (локально 4278), `GATEWAY_GRPC_HOST`, `GATEWAY_GRPC_PORT` (50050), `INCLUDE_TESTING_MODULE`                                     |
| Gateway DB         | `PRISMA_DB_URL`, `PRISMA_DB_URL_DIRECT` (для миграций), локальная `gateway_db` на 5434                                                             |
| RabbitMQ           | `RABBITMQ_URL`, `NOTIFICATION_QUEUE_NAME`, `PAYMENT_ACCOUNT_QUEUE_NAME`                                                                            |
| JWT                | `JWT_SECRET`, `ACCESS_TOKEN_EXPIRE_TIME`, `REFRESH_TOKEN_EXPIRE_TIME`                                                                              |
| Внутренние сервисы | `POST_SERVICE_GRPC_URL`, `FILE_SERVICE_GRPC_URL`, `PAYMENT_SERVICE_GRPC_URL`, `NOTIFICATION_SERVICE_GRPC_URL`, `FILES_SERVICE_URL`                 |
| Внешние интеграции | `FRONTEND_URL`, `SUCCESS_PAYMENT_URL`, `CANCEL_PAYMENT_URL`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, `RECAPTCHA_SECRET` |

Секреты подключения PostgreSQL/RabbitMQ держать вне репозитория. При `MESSENGER_ENABLED=false` (значение по умолчанию) Messenger URL необязателен, Gateway и `/notifications` запускаются штатно. При включении требуется только `MESSENGER_SERVICE_GRPC_URL`. Внутренний gRPC использует plaintext, TLS-файлы и отдельный TLS Secret больше не требуются. Публичный WebSocket по-прежнему проверяет JWT и сессию.

### Генерация Prisma, миграции и запуск

Из корня проекта при подготовленных локальных env:

```powershell
$env:NODE_ENV='development'
pnpm run prisma:generate
pnpm run prisma:messenger:generate
pnpm exec prisma migrate deploy --config apps/main-gateway-service/src/core/prisma/prisma.config.ts
pnpm exec prisma migrate deploy --config apps/micro-messenger-service/src/core/prisma/prisma.config.ts
pnpm exec prisma migrate status --config apps/micro-messenger-service/src/core/prisma/prisma.config.ts
```

Готовая цепочка Messenger содержит `20261219120000_add_messenger`. Для её применения используется `migrate deploy`. Если внести изменения в proto в будущем, целевая генерация — `pnpm exec buf generate libs/contracts/src/proto --path libs/contracts/src/proto/inctagram/messenger/v1/messenger.proto`. Готовый сгенерированный контракт уже присутствует в репозитории.

В двух отдельных терминалах:

```powershell
pnpm run start:messenger
```

```powershell
pnpm run start:dev
```

Для полноценного приложения с уже настроенными env, миграциями и Prisma Client прочих MS существует `pnpm run start:all:messenger`. В том числе текущий REST-профиль использует Post MS для числа публикаций. Для проверки поиска, чата, истории и Messenger health достаточно Gateway, Messenger, PostgreSQL и RabbitMQ с валидными тестовыми аккаунтами/сессиями. Для регистрации, подтверждения почты и чтения полного профиля использовать штатные Notification/Post MS согласно проектным настройкам.

### Проверка gRPC через Swagger Gateway

1. Открыть `http://localhost:4278/api/v1` (Swagger Gateway), получить `accessToken` пользователя через штатный `POST /api/v1/auth/login`. В Swagger нажать **Authorize** и задать Bearer access token.
2. В группе **Messenger** выполнить `GET /api/v1/messenger/health` (**Try it out → Execute**).
3. Убедиться в `200` и теле `{ "status": "ok" }`. Gateway выполняет один внутренний `MessengerService.Health` с таймаутом 1 секунда. SQL в Messenger DB отсутствует, в Gateway DB выполняется проверка сессии.
4. Для проверки ошибки в локальной среде временно остановить только Messenger MS и повторить запрос с действующим JWT. Ожидается `503` с сообщением `Messenger unavailable`. Затем запустить Messenger снова и получить `200`.

| Условие                                     |                                         HTTP |
| ------------------------------------------- | -------------------------------------------: |
| Успешный RPC                                |                                          200 |
| Недоступный Messenger, таймаут              |                                          503 |
| JWT отсутствует/недействителен              |                                          401 |
| Gateway запущен с `MESSENGER_ENABLED=false` | 404 (маршрут и группа Messenger отсутствуют) |

Health подтверждает доступность внутреннего gRPC. Готовность RabbitMQ-доставки клиент получает по WebSocket `messenger.ready`. Локальный HTTP health самого Messenger — `GET http://127.0.0.1:4355/api/v1/health`. Ручной gRPC health endpoint не запускает регулярного опроса. [Health controller](apps/main-gateway-service/src/modules/messenger/api/messenger-health.controller.ts) · [gRPC client](apps/main-gateway-service/src/modules/messenger/infrastructure/messenger-grpc.client.ts).

### Конфигурация выкладки для владельца

Messenger сохраняет назначенные DevOps порты 4517 (HTTP) и 50055 (gRPC). В Kubernetes предусмотрен `ClusterIP` `micro-messenger-service` с `port` и `targetPort` 50055. Для Gateway в том же namespace `nymbi-org` указан `MESSENGER_SERVICE_GRPC_URL=micro-messenger-service:50055` непосредственно в Gateway Deployment. `MESSENGER_ENABLED` в манифесте оставлен `false` до согласованного включения, затем владелец меняет его на `true`.

В [Deployment](apps/micro-messenger-service/deployment.yaml) для существующего `micro-messenger-service-20-12-2006-production-config-secret` требуются ключи `PRISMA_DB_URL`, `RABBITMQ_URL`. TLS Secret и mount исключены из Deployment. У приложения HTTP readiness probe на `/api/v1/health`. [Service](apps/micro-messenger-service/service.yaml) и [Jenkinsfile](apps/micro-messenger-service/Jenkinsfile) используют тот же gRPC-порт. [Dockerfile](apps/micro-messenger-service/Dockerfile) генерирует Prisma Client, собирает Messenger, применяет миграции перед стартом.

По решению владельца от TLS отказались из-за невозможности установки TLS Secret. Внутренний gRPC теперь использует plaintext. Для ограничения доступа подготовлена [NetworkPolicy](apps/micro-messenger-service/network-policy.yaml), которая разрешает TCP 50055 только pod Gateway с label `project: main-gateway-service-14-04-2026` в том же namespace. Jenkins применяет её перед Service и Deployment. Messenger доверяет переданному `actorId`, поэтому при отсутствии сетевой изоляции другой pod сможет подменить этот ID. Перед включением трафика владелец проверяет поддержку NetworkPolicy сетевым плагином, отсутствие пересекающихся разрешающих политик, успешный health из Gateway и запрет подключения к `micro-messenger-service:50055` из обычного pod другого микросервиса. [Kubernetes NetworkPolicy](https://kubernetes.io/docs/concepts/services-networking/network-policies/). Фактическая фильтрация трафика в production не проверена локально. Оба приложения обновляются согласованно, поскольку TLS и plaintext несовместимы на одном gRPC listener.

## 5. Результаты локальной приёмки

Все проверки с БД выполнялись на одноразовой локальной PostgreSQL и RabbitMQ. Исходная приёмка этапов 1–4 проводилась с mTLS, после изменения транспорта fixture использует реальный внутренний plaintext gRPC и WebSocket без сертификатов. Только счётчик публикаций существующего REST-профиля заменён тестовым ответом. В целевых сценариях повторной доставки управляемо воспроизведены сбой confirm и задержка RPC.

| Риск / критерий UC-1                                                                                                      | Результат |
| ------------------------------------------------------------------------------------------------------------------------- | --------- |
| Доставка отправителю и получателю, ACK после commit; откат транзакции при ошибке outbox                                   | PASS      |
| Пустой текст, чужой чат, неверный JWT/Origin, бан/удаление peer, отзыв сессии                                             | PASS      |
| Конкурентное открытие пары и повтор Send; конфликт при изменённом тексте                                                  | PASS      |
| История, offline/reconnect, пропуск последнего live-события, переходы курсоров                                            | PASS      |
| Отмена RabbitMQ consumer и восстановление подписки                                                                        | PASS      |
| Пустой список до сообщения, одинаковые даты, две страницы, `cursor:null`, превью и пакетное чтение профилей               | PASS      |
| Два независимых полных Gateway в разных Node.js-процессах, потеря очереди одного и catch-up через другой                  | PASS      |
| Outbox fencing позднего confirm, стабильный eventId, backoff, восьмая terminal FAILED и отсутствие частого пустого опроса | PASS      |
| Защищённый Swagger health 200/401/503, таймаут и отключённый Messenger                                                    | PASS      |
| `MESSENGER_ENABLED=false` без Messenger credentials, работоспособность `/notifications`                                   | PASS      |
| Пустая БД Gateway — 12 миграций, пустая Messenger DB — одна миграция, `migrate status` актуален                           | PASS      |
| EXPLAIN, SQL по БД, BEGIN/COMMIT, retry, idle, отсутствие SQL в Messenger при health                                      | PASS      |

После перевода на plaintext полный Messenger fixture повторно прошёл **10/10** тестов без TLS-файлов, включая проверку членства непосредственно через gRPC. Измерительный сценарий этапа 4 до изменения транспорта — **1/1**. Регрессии уведомлений, DI и фоновых процессов — **18/18** на этапе 3. Сборки Gateway и Messenger MS, ESLint и Prettier прошли. На этапе подготовки файлов выкладки чистая Docker-сборка и локальный запуск образа подтвердили миграцию, HTTP 4517, gRPC 50055 по mTLS и отказ без клиентского сертификата. Этап 4 повторно проверил сборку и миграции на текущем коде. Одноразовые контейнеры были удалены после прогонов.

Команды для повторной приёмки:

```powershell
pnpm run build:micro-messenger-service
pnpm run build:main-gateway-service
pnpm exec jest --config apps/main-gateway-service/test/jest.config.ts --runInBand --runTestsByPath apps/main-gateway-service/test/messenger/messenger.integration-spec.ts
pnpm exec jest --config apps/main-gateway-service/test/jest.config.ts --runInBand --runTestsByPath apps/main-gateway-service/test/unit/notifications-websocket.gateway.spec.ts apps/main-gateway-service/test/unit/payment-entitlement-bootstrap-di.spec.ts apps/main-gateway-service/test/superadmin/background-outbox.integration-spec.ts apps/main-gateway-service/test/superadmin/background-polling.spec.ts
$env:MESSENGER_MEASUREMENTS='true'
try {
  pnpm exec jest --config apps/main-gateway-service/test/jest.config.ts --runInBand --runTestsByPath apps/main-gateway-service/test/messenger/messenger.integration-spec.ts -t 'measures Messenger SQL budget'
} finally {
  Remove-Item Env:MESSENGER_MEASUREMENTS
}
```

Источники результатов — [интеграционный fixture](apps/main-gateway-service/test/messenger/messenger.integration-spec.ts), [измерительный fixture](apps/main-gateway-service/test/messenger/messenger-budget.fixture.ts), [план с фактическими результатами этапов 1–4](MESSENGER_IMPLEMENTATION_PLAN.md).

## 6. Расчёт нагрузки

Фактические SQL измерены на одноразовой БД через `pg_stat_statements`. В таблице команды `BEGIN` и `COMMIT` выделены отдельно. Суммарные значения включают их.

| Действие                                            | Gateway SQL | Messenger SQL без BEGIN/COMMIT | BEGIN | COMMIT | Messenger всего |
| --------------------------------------------------- | ----------: | -----------------------------: | ----: | -----: | --------------: |
| Старт Messenger                                     |           0 |                              1 |     0 |      0 |               1 |
| Старт Gateway с Messenger / без него                |           2 |                              0 |     0 |      0 |               0 |
| Простой без пользователей, 5 секунд                 |           0 |                              0 |     0 |      0 |               0 |
| Один пустой проход Messenger                        |           0 |                              1 |     0 |      0 |               1 |
| Один WebSocket handshake                            |           1 |                              0 |     0 |      0 |               0 |
| Поиск username                                      |           2 |                              0 |     0 |      0 |               0 |
| Open новой пары                                     |           2 |                              1 |     0 |      0 |               1 |
| Open существующей пары                              |           2 |                              2 |     0 |      0 |               2 |
| Список диалогов, непустая страница                  |           2 |                              1 |     0 |      0 |               1 |
| Пустой список диалогов                              |           1 |                              1 |     0 |      0 |               1 |
| История / catch-up, одна страница                   |           1 |                              2 |     0 |      0 |               2 |
| Новое Send + relay + доставка двум активным сессиям |           4 |                              8 |     1 |      1 |              10 |
| Повтор Send                                         |           2 |                              2 |     1 |      1 |               4 |
| Send + первый неудачный confirm                     |           2 |                              7 |     1 |      1 |               9 |
| Успешный повтор outbox + доставка двум сессиям      |           2 |                              3 |     0 |      0 |               3 |
| Ручной health-check                                 |           1 |                              0 |     0 |      0 |               0 |

Планы запросов исследованы на 10 199 строках Messenger DB (2001 Conversation, 8198 Message, включая синтетическую активность и горячую историю на 1000 сообщений), размер страницы 20. В прогретом кэше при `EXPLAIN (ANALYZE, BUFFERS)`:

| Запрос                                         | Execution, мс | Shared hits / reads |
| ---------------------------------------------- | ------------: | ------------------: |
| Список активного пользователя, первая страница |         0,246 |              70 / 0 |
| Следующая страница                             |         0,262 |              70 / 0 |
| Список редкого пользователя                    |         0,100 |               8 / 0 |
| История latest (проверка участника + страница) |         0,108 |               7 / 0 |
| История beforeSeq                              |         0,072 |               6 / 0 |
| История afterSeq                               |         0,091 |               7 / 0 |

Работают существующие индексы `(participantAId,lastActivityAt,id)`, `(participantBId,lastActivityAt,id)`, Conversation PK и `(conversationId,seq)` Message. N+1 на странице отсутствует. Дополнительные индексы на измеренном распределении не потребовались.

**Простой.** Messenger выполняет один пустой SQL claim с интервалом 20 минут после завершения прохода, плюс один при старте. Реальное значение таймера после пустого прохода составило около 1 199 970 мс; полный двадцатиминутный интервал в измерении не ожидался. Первый повтор outbox после управляемого сбоя наблюдался через 29 997 мс. Фоновая добавка Gateway от Messenger равна нулю. Существующий фон Gateway (два relay каждые 20 минут и avatar cron каждые 10 минут) составляет около 8640 пустых SQL за 30 дней на реплику, два startup SQL измерены при обоих состояниях флага. Он входит в baseline проекта.

Месячная формула для новой нагрузки, в SQL statements:

- Messenger DB ≈ `2160*Rm + Km + 7*M + 4*D + 2*A + W + O_new + 2*O_existing + L_full + L_empty + 2*H + E_m`.
- Gateway DB ≈ `C + 2*Q + 2*(O_new+O_existing) + 2*L_full + L_empty + H + 2*(M+D) + S_total + K + E_g`.

Здесь `Rm` — реплики Messenger, `Km` — запуски реплик за месяц, `M` — новые сообщения, `D` — повторы Send, `A` — попытки outbox, `W` — пустые проходы вслед за drain, `O_new/O_existing` — открытия, `L_full/L_empty` — страницы диалогов, `H` — страницы истории/catch-up, `C` — handshake, `Q` — поиск, `S_total` — проверки live-сессий на всех Gateway, `K` — авторизованные ручные health-check и `E_m/E_g` — дополнительные запросы, ошибки, миграции и другие расходы за период. Отдельно учитывать существующий расход всех БД workspace и резерв.

Одна реплика Messenger с одним запуском даёт 2161 фоновую операцию за 30 дней (1,08% от 200 000). Пример при 10 000 отдельных новых сообщениях с двумя онлайн-сессиями, одном запуске, успешном confirm и одном пустом claim после каждого сообщения даёт 102 161 Messenger SQL и 40 000 Gateway SQL, всего 142 161. До существующих сервисов, открытий, поиска, списка, истории, health и резерва остаётся 57 839. Это иллюстрация с явно заданным трафиком, не прогноз использования проекта.

В [Prisma Postgres FAQ](https://www.prisma.io/docs/postgres/faq#what-is-an-operation) описан учёт сообщений Query/Execute, включая транзакционные и служебные запросы. Локальные числа SQL — оценка операций провайдера для используемого PrismaPg. Фактический счётчик и лимит Prisma workspace требуют проверки владельцем.

## 7. Два открытых пункта перед включением трафика

- [ ] **Общий бюджет Prisma workspace.** Подтвердить действующий тариф и область лимита 200 000, текущий и прогнозируемый baseline всех БД, количество реплик и ожидаемый трафик Messenger. Согласовать резерв (в плане предложено 20 000) и проверить условие `baseline + Messenger DB + добавка Gateway DB + reserve <= 200000` на оставшийся период и следующий полный месяц. Общий бюджет пока не подтверждён.
- [ ] **Частотные ограничения.** Утвердить лимиты на send, open, list, history, поиск и health на пользователя и общий пул реплик, а также реакцию на превышение и место контрольной реализации. Уже действуют максимальный размер текста 2000, страница Messenger 50, курсор 2048 символов, поиск до 100 строк, таймауты RPC 5/1 с, RabbitMQ prefetch 4, drain до 20 записей, lease 30 с, confirm 5 с, 8 попыток с backoff и пустой проход каждые 20 минут. Численные клиентские квоты запросов в единицу времени ещё не согласованы и не реализованы. При согласовании использовать измеренные SQL-коэффициенты из раздела 6.

Этап 5 передаёт реализованный backend, документацию и доказательства локальной приёмки. Выкладку и решение о включении трафика выполняет владелец проекта после согласования двух пунктов выше.
