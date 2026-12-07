# AGENTE — Núcleo LLM de Automação Residencial

> Módulo **AGENTE** do **Sistema IoT Inteligente com Agente LLM**, integrado ao bot de WhatsApp **[WWEBJS-BOT](https://github.com/MarceloJoseVieira/WWEBJS-BOT)**.

Projeto da Unidade III da disciplina **IMD0907 – Tecnologias de Comunicação para Internet das Coisas (T01)**  
Universidade Federal do Rio Grande do Norte (UFRN) · Instituto Metrópole Digital · Bacharelado em Tecnologia da Informação

**Autores:** Marcelo José Vieira da Silva · Matheus Rodrigues do Rego  
**Natal, 2026**

---

## Sumário

- [Visão geral](#visão-geral)
- [Arquitetura](#arquitetura)
- [Estrutura do repositório](#estrutura-do-repositório)
- [Fluxo de funcionamento](#fluxo-de-funcionamento)
- [Comunicação MQTT](#comunicação-mqtt)
- [Ferramentas do agente](#ferramentas-do-agente)
- [Segurança e resiliência](#segurança-e-resiliência)
- [Configuração e execução](#configuração-e-execução)
- [Uso de IA no desenvolvimento](#uso-de-ia-no-desenvolvimento)
- [Tecnologias](#tecnologias)

---

## Visão geral

Este repositório contém o serviço **AGENTE** em **Node.js**, responsável pela interpretação de solicitações em linguagem natural por meio de um modelo de linguagem (LLM) via **OpenRouter** e pela integração controlada com o **Home Assistant**.

Em conjunto com o repositório **[WWEBJS-BOT](https://github.com/MarceloJoseVieira/WWEBJS-BOT)** (que gerencia o WhatsApp, transcrição de áudio, comandos diretos de fallback e entrega de respostas), o AGENTE garante que o modelo atue **exclusivamente dentro dos limites** definidos por ferramentas declaradas explicitamente em [`src/ferramentas/index.js`](src/ferramentas/index.js):

- Consulta do estado atual de sensores e dispositivos autorizados;
- Consulta do histórico numérico de temperatura e umidade (com mínimo, máximo, média e tendência);
- Acionamento do script que liga a TV da sala e abre o Globoplay;
- Acionamento do script que desliga a TV da sala.

---

## Arquitetura

O sistema completo é dividido em dois repositórios principais conectados por um broker MQTT (**Mosquitto**):

| Repositório | Responsabilidade |
|---|---|
| **[WWEBJS-BOT](https://github.com/MarceloJoseVieira/WWEBJS-BOT)** | Integração com WhatsApp (`whatsapp-web.js`), transcrição de áudio (`faster-whisper`), MQTT, fallback direto e entrega das respostas |
| **AGENTE** *(este repositório)* | Validação de mensagens, monitoramento de status/contexto via MQTT, orquestração com LLM (OpenRouter) e execução de ferramentas no Home Assistant |

```mermaid
flowchart LR
    U[Usuário WhatsApp] <--> W["WWEBJS-BOT<br/>whatsapp-web.js"]
    W <--> M["Broker MQTT<br/>Mosquitto"]
    M <--> A["AGENTE LLM<br/>(este repositório)"]
    A <-->|API REST| H[Home Assistant]
    H -->|bot/estado/tv| M
    W -.->|fallback direto| H
```

### Papel dos componentes

- **[WWEBJS-BOT](https://github.com/MarceloJoseVieira/WWEBJS-BOT)** — porta de entrada e saída com o usuário via WhatsApp; converte áudios em texto e publica as mensagens no broker MQTT, além de manter comandos diretos de fallback caso o AGENTE esteja indisponível.
- **Mosquitto (MQTT)** — camada de transporte desacoplada entre o bot, o AGENTE e notificações do Home Assistant.
- **AGENTE** — consome mensagens de `bot/entrada`, mantém o último estado conhecido da TV recebido em `bot/estado/tv`, publica sua disponibilidade em `bot/agente/status` e consulta o OpenRouter com *function calling*.
- **OpenRouter** — interface unificada entre o AGENTE e o modelo LLM configurado.
- **Home Assistant** — plataforma de automação residencial acessada via API REST (`/api/states`, `/api/history/period` e `/api/services/script/turn_on`).

---

## Estrutura do repositório

```text
AGENTE/
├── package.json
├── package-lock.json
└── src/
    ├── agente.js             # Ponto de entrada, handlers MQTT, validação e heartbeat
    ├── config.js             # Leitura e validação das variáveis de ambiente (.env)
    ├── mqtt.js               # Conexão MQTT, QoS 1, reconexão automática e LWT (offline)
    ├── openrouter.js         # Prompt de sistema, chamadas ao OpenRouter, retry/cooldown e tool loop
    └── ferramentas/
        └── index.js          # Allowlists, schemas Zod, definições de ferramentas e chamadas REST ao HA
```

---

## Fluxo de funcionamento

1. O usuário envia uma mensagem (texto ou áudio transcrito) ao **[WWEBJS-BOT](https://github.com/MarceloJoseVieira/WWEBJS-BOT)**, que a publica no tópico `bot/entrada`.
2. O AGENTE valida o JSON recebido contra um schema estrito (`zod`) em `src/agente.js`.
3. O AGENTE monta o contexto com as instruções permanentes (`SYSTEM_PROMPT`) e, caso disponível, o último estado da TV armazenado via `bot/estado/tv`.
4. A requisição é enviada ao modelo configurado no **OpenRouter** com as ferramentas permitidas (`tool_choice: 'auto'`, `parallel_tool_calls: false`).
5. Se o modelo solicitar uma ferramenta, o AGENTE valida os argumentos com `zod` e executa a operação correspondente na API REST do **Home Assistant**.
6. O resultado real da ferramenta é devolvido ao modelo (com `tool_choice: 'none'`) para formular a resposta final em português brasileiro.
7. O AGENTE publica a resposta no tópico `bot/saida`, e o **[WWEBJS-BOT](https://github.com/MarceloJoseVieira/WWEBJS-BOT)** a encaminha ao usuário no WhatsApp.

> O usuário **nunca** se comunica diretamente com o AGENTE ou com o Home Assistant.

---

## Comunicação MQTT

Todos os tópicos utilizam **QoS 1** e payloads em **JSON** definidos em [`src/config.js`](src/config.js) e [`src/agente.js`](src/agente.js):

| Tópico | Direção no AGENTE | Finalidade |
|---|---|---|
| `bot/entrada` | Assina | Recebe mensagens enviadas pelo **WWEBJS-BOT** para processamento pelo LLM |
| `bot/saida` | Publica | Envia a resposta final (ou mensagem de indisponibilidade) de volta ao **WWEBJS-BOT** |
| `bot/estado/tv` | Assina | Atualiza o estado local conhecido da TV publicado pelo Home Assistant (sem chamar o LLM) |
| `bot/agente/status` | Publica (`retain: true`) | Indica disponibilidade (`online` na inicialização e a cada 30 s; `offline` via LWT) |

<details>
<summary>Contratos JSON dos tópicos</summary>

- **`bot/entrada`** (validado estritamente com `z.object(...).strict()`):
  ```json
  {
    "from": "5584999999999",
    "chatId": "5584999999999@c.us",
    "text": "Qual é a temperatura atual?",
    "messageType": "text",
    "messageId": "msg-123",
    "timestamp": "2026-01-01T12:00:00.000Z"
  }
  ```
  *(Os campos `messageType` (`"text" | "audio"`), `messageId` e `timestamp` são opcionais.)*

- **`bot/saida`**:
  ```json
  {
    "to": "5584999999999@c.us",
    "text": "A temperatura atual é de 26 °C.",
    "messageId": "msg-123",
    "timestamp": "2026-01-01T12:00:02.000Z"
  }
  ```

- **`bot/estado/tv`** (aceita apenas `entity_id === "media_player.sala_de_estar_32_semp_roku_tv"`):
  ```json
  {
    "entity_id": "media_player.sala_de_estar_32_semp_roku_tv",
    "new_state": "on",
    "source": "Globoplay",
    "friendly_name": "Sala de estar 32\" Semp Roku TV",
    "timestamp": "2026-01-01T12:00:00.000Z"
  }
  ```

- **`bot/agente/status`**:
  ```json
  {
    "status": "online",
    "timestamp": "2026-01-01T12:00:00.000Z"
  }
  ```

</details>

---

## Ferramentas do agente

As ferramentas disponíveis para o modelo estão centralizadas em [`src/ferramentas/index.js`](src/ferramentas/index.js).

### Entidades autorizadas

Apenas esta *allowlist* é aceita pelas ferramentas de consulta:

| Tipo | Entidade |
|---|---|
| Sensor | `sensor.temperatura_virtual` |
| Sensor | `sensor.umidade_virtual` |
| Televisão | `media_player.sala_de_estar_32_semp_roku_tv` |

### `consultar_estado`

Consulta o estado atual de uma entidade autorizada por meio de `GET /api/states/{entity_id}`.

- **Entidades permitidas:** `sensor.temperatura_virtual`, `sensor.umidade_virtual` e `media_player.sala_de_estar_32_semp_roku_tv`.
- **Retorno:** `entity_id`, `state`, atributos selecionados (`friendly_name`, `unit_of_measurement`, `temperature`, `brightness`), `last_changed` e `last_updated`.
- **Exemplos:** *"Qual é a temperatura atual?"*, *"Qual é a umidade?"*, *"A TV está ligada?"*

### `consultar_historico`

Consulta a evolução numérica de um sensor via `GET /api/history/period/{inicio}` e calcula estatísticas do período.

- **Entidades permitidas:** apenas `sensor.temperatura_virtual` e `sensor.umidade_virtual` (a TV não é consultada como histórico).
- **Parâmetro `horas`:** inteiro entre `1` e `24`.
- **Retorno:** quantidade de `amostras`, `minimo`, `maximo`, `media`, `primeiro_valor`, `ultimo_valor` e `tendencia` (`alta`, `queda` ou `estável`).
- **Exemplos:** *"Como ficou a temperatura nas últimas três horas?"*, *"A umidade aumentou durante a última hora?"*

### `solicitar_ligar_tv_globoplay`

Liga a TV da sala e executa a sequência configurada para abrir o Globoplay via `POST /api/services/script/turn_on`.

- **Script fixo:** `script.ligar_tv_e_abrir_globoplay`
- **Exemplos:** *"Ligue a TV e abra o Globoplay."*, *"Quero assistir agora."*
- **Fallback no [WWEBJS-BOT](https://github.com/MarceloJoseVieira/WWEBJS-BOT):** `/ligar tv`

### `solicitar_desligar_tv`

Desliga a TV da sala via `POST /api/services/script/turn_on`.

- **Script fixo:** `script.desligar_tv_da_sala`
- **Exemplo:** *"Desligue a TV."*
- **Fallback no [WWEBJS-BOT](https://github.com/MarceloJoseVieira/WWEBJS-BOT):** `/desligar tv`

---

## Segurança e resiliência

- **Allowlists de entidades e scripts:** apenas as entidades em `allowedEntities` e os scripts em `allowedScripts` podem ser alcançados; não é possível passar entidades, serviços ou parâmetros arbitrários.
- **Validação estrita com Zod:** tanto o payload recebido em `bot/entrada` quanto os argumentos das ferramentas (`consultar_estado` e `consultar_historico`) passam por validação antes de qualquer ação.
- **Execução única por interação:** `parallel_tool_calls: false` e verificação explícita que rejeita respostas com mais de uma chamada de ferramenta no mesmo turno.
- **System prompt restritivo:** orienta o modelo a nunca inventar estados/resultados, nunca pedir confirmação adicional para ações autorizadas e recusar comandos fora das ferramentas declaradas.
- **Proteção contra rate limit e falhas transitórias:** tratamento de HTTP `429` no OpenRouter com janela de *cooldown* (`retry-after` ou 60 s padrão) e até 1 tentativa de *retry* (`MAX_TRANSIENT_RETRIES = 1`) para erros transitórios (HTTP 5xx ou erros de rede).
- **Monitoramento de saúde (LWT + Heartbeat):** publicação periódica de `online` a cada 30 s e *Last Will and Testament* (`offline`) em `bot/agente/status`, permitindo ao **[WWEBJS-BOT](https://github.com/MarceloJoseVieira/WWEBJS-BOT)** acionar o fallback quando necessário.
- **Segredos isolados:** credenciais e tokens carregados via `.env` (ignorado no `.gitignore`).

---

## Configuração e execução

### Pré-requisitos

- **Node.js** (com suporte a `fetch` nativo — v18+ recomendada)
- Broker **MQTT** acessível (ex.: Mosquitto)
- Instância do **Home Assistant** acessível com *Long-Lived Access Token* e os scripts/entidades configurados
- Chave de API da plataforma **OpenRouter**
- Serviço **[WWEBJS-BOT](https://github.com/MarceloJoseVieira/WWEBJS-BOT)** em execução para a comunicação via WhatsApp

### Instalação

```bash
git clone https://github.com/MarceloJoseVieira/AGENTE.git
cd AGENTE
npm install
```

### Variáveis de ambiente

Crie um arquivo `.env` na raiz do projeto com as variáveis exigidas por [`src/config.js`](src/config.js):

| Variável | Obrigatória | Padrão | Descrição |
|---|---|---|---|
| `MQTT_URL` | Sim | — | URL do broker MQTT (ex.: `mqtt://localhost:1883`) |
| `MQTT_USER` | Não | `undefined` | Usuário de autenticação no broker MQTT |
| `MQTT_PASSWORD` | Não | `undefined` | Senha de autenticação no broker MQTT |
| `MQTT_CLIENT_ID` | Não | `agente-<timestamp>` | Identificador do cliente MQTT |
| `OPENROUTER_API_KEY` | Sim | — | Chave de API do OpenRouter |
| `OPENROUTER_MODEL` | Não | `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free` | Modelo LLM utilizado no OpenRouter |
| `OPENROUTER_BASE_URL` | Não | `https://openrouter.ai/api/v1` | URL base da API do OpenRouter |
| `HA_URL` | Sim | — | URL base do Home Assistant (ex.: `http://localhost:8123`) |
| `HA_TOKEN` | Sim | — | Token de acesso de longa duração do Home Assistant |

Exemplo de `.env`:

```env

```

### Execução

```bash
npm start
```

O comando executa `node src/agente.js`, conecta ao broker MQTT, publica o status `online` em `bot/agente/status` e passa a escutar os tópicos `bot/entrada` e `bot/estado/tv`.

---

## Uso de IA no desenvolvimento

O projeto contou com ferramentas de inteligência artificial como apoio técnico no planejamento, desenvolvimento e documentação. Foram obtidas orientações para:

- Implementação do protocolo **MQTT** (`mqtt.js`, QoS 1, LWT e heartbeat);
- Orquestração de *function calling* com o **OpenRouter** e tratamento de falhas;
- Validação de contratos e argumentos com **Zod**;
- Comunicação com o **Home Assistant** via **API REST**;
- Integração com o **[WWEBJS-BOT](https://github.com/MarceloJoseVieira/WWEBJS-BOT)** (`whatsapp-web.js` e `faster-whisper`).

---

## Tecnologias

`Node.js`  · `Home Assistant` · `MQTT / Mosquitto`  · [`WWEBJS-BOT`](https://github.com/MarceloJoseVieira/WWEBJS-BOT)
