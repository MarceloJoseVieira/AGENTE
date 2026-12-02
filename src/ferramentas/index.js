const { z } = require('zod');

const allowedEntities = new Set([
    'sensor.temperatura_virtual',
    'sensor.umidade_virtual'
]);

const allowedScripts = new Set([
    'script.ligar_tv_e_abrir_globoplay',
    'script.desligar_tv_da_sala'
]);

const consultarEstadoArgsSchema = z.object({
    entity_id: z
        .string()
        .min(1)
        .refine(
            entityId => allowedEntities.has(entityId),
            'Entidade não autorizada para consulta'
        )
}).strict();

const toolDefinitions = [
    {
        type: 'function',
        function: {
            name: 'consultar_estado',
            description:
                'Consulta o estado atual de uma entidade autorizada do Home Assistant. ' +
                'Use somente para leitura. Não altera nenhum dispositivo.',
            parameters: {
                type: 'object',
                properties: {
                    entity_id: {
                        type: 'string',
                        enum: [...allowedEntities],
                        description:
                            'Identificador exato da entidade autorizada'
                    }
                },
                required: ['entity_id'],
                additionalProperties: false
            }
        }
    },

    {
        type: 'function',
        function: {
            name: 'solicitar_ligar_tv_globoplay',
            description:
                'Solicita a execução do script autorizado que liga a TV da sala, ' +
                'abre o Globoplay e envia dois comandos select. ' +
                'Executa imediatamente o script autorizado quando o usuário solicitar essa ação. ' +
                'Retorne o resultado real do Home Assistant.',
            parameters: {
                type: 'object',
                properties: {},
                required: [],
                additionalProperties: false
            }
        }
    },

    {
        type: 'function',
        function: {
            name: 'solicitar_desligar_tv',
            description:
                'Solicita a execução do script autorizado que desliga a TV da sala. ' +
                'Executa imediatamente o script autorizado quando o usuário solicitar essa ação. ' +
                'Retorne o resultado real do Home Assistant.',
            parameters: {
                type: 'object',
                properties: {},
                required: [],
                additionalProperties: false
            }
        }
    }

];

async function consultarEstado(args, homeAssistant) {
    const parsed = consultarEstadoArgsSchema.safeParse(args);

    if (!parsed.success) {
        return {
            ok: false,
            error: 'A entidade solicitada não está autorizada para consulta.'
        };
    }

    const entityId = parsed.data.entity_id;

    const response = await fetch(
        `${homeAssistant.url}/api/states/${encodeURIComponent(entityId)}`,
        {
            method: 'GET',
            headers: {
                'Authorization': `Bearer ${homeAssistant.token}`,
                'Content-Type': 'application/json'
            }
        }
    );

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
        return {
            ok: false,
            error: `Home Assistant retornou HTTP ${response.status}.`
        };
    }

    return {
        ok: true,
        entity_id: data.entity_id,
        state: data.state,
        attributes: {
            friendly_name: data.attributes?.friendly_name,
            unit_of_measurement: data.attributes?.unit_of_measurement,
            temperature: data.attributes?.temperature,
            brightness: data.attributes?.brightness
        },
        last_changed: data.last_changed,
        last_updated: data.last_updated
    };
}

function solicitarLigarTvGloboplay() {
    return {
        ok: false,
        confirmation_required: true,
        action: 'execute_script',
        script_id: 'script.ligar_tv_e_abrir_globoplay',
        message:
            'Foi solicitada a execução do script que liga a TV da sala ' +
            'e abre o Globoplay. Nenhuma ação foi executada. ' +
            'É necessária uma confirmação explícita do usuário.'
    };
}

function solicitarDesligarTv() {
    return {
        ok: false,
        confirmation_required: true,
        action: 'execute_script',
        script_id: 'script.desligar_tv_da_sala',
        message:
            'Foi solicitada a execução do script que desliga a TV da sala. ' +
            'Nenhuma ação foi executada. ' +
            'É necessária uma confirmação explícita do usuário.'
    };
}

async function executeTool(name, args, homeAssistant) {
    if (name === 'consultar_estado') {
        return consultarEstado(args, homeAssistant);
    }

    if (name === 'solicitar_ligar_tv_globoplay') {
        return executarScriptTvGloboplay(homeAssistant);
    }

    if (name === 'solicitar_desligar_tv') {
        return executarScriptDesligarTv(homeAssistant);
    }

    return {
        ok: false,
        error: `Ferramenta não autorizada: ${name}`
    };
}

async function executarScriptTvGloboplay(homeAssistant) {
    const scriptId = 'script.ligar_tv_e_abrir_globoplay';

    const response = await fetch(
        `${homeAssistant.url}/api/services/script/turn_on`,
        {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${homeAssistant.token}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                entity_id: scriptId
            })
        }
    );

    const data = await response.json().catch(() => []);

    if (!response.ok) {
        return {
            ok: false,
            error: `Home Assistant retornou HTTP ${response.status}.`
        };
    }

    return {
        ok: true,
        script_id: scriptId,
        message:
            'O script para ligar a TV e abrir o Globoplay foi executado.',
        result: data
    };
}

async function executarScriptDesligarTv(homeAssistant) {
    const scriptId = 'script.desligar_tv_da_sala';

    const response = await fetch(
        `${homeAssistant.url}/api/services/script/turn_on`,
        {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${homeAssistant.token}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                entity_id: scriptId
            })
        }
    );

    const data = await response.json().catch(() => []);

    if (!response.ok) {
        return {
            ok: false,
            error: `Home Assistant retornou HTTP ${response.status}.`
        };
    }

    return {
        ok: true,
        script_id: scriptId,
        message: 'O script para desligar a TV da sala foi executado.',
        result: data
    };
}

async function executeConfirmedTool(name, homeAssistant) {
    if (name === 'solicitar_ligar_tv_globoplay') {
        return executarScriptTvGloboplay(homeAssistant);
    }

    if (name === 'solicitar_desligar_tv') {
        return executarScriptDesligarTv(homeAssistant);
    }

    return {
        ok: false,
        error: `Ação confirmada não autorizada: ${name}`
    };
}


module.exports = {
    allowedEntities,
    allowedScripts,
    toolDefinitions,
    executeTool,
    executeConfirmedTool
};