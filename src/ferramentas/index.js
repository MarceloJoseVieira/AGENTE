const { z } = require('zod');

const allowedEntities = new Set([
    'sensor.temperatura_virtual',
    'sensor.umidade_virtual'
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

async function executeTool(name, args, homeAssistant) {
    if (name === 'consultar_estado') {
        return consultarEstado(args, homeAssistant);
    }

    return {
        ok: false,
        error: `Ferramenta não autorizada: ${name}`
    };
}

module.exports = {
    toolDefinitions,
    executeTool
};