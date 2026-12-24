---
name: lab-strategy-bootstrap
description: Iniciar o retomar una estrategia desde una conversación de GaleCore Lab cuando el usuario pide trabajar una estrategia sobre un símbolo, diseñarla o preparar su recorrido E2E a SHADOW. Coordina las capacidades del harness existente. No activar para chat personal ni una consulta aislada de precio.
---

# Bootstrap de estrategia en Lab

El proyecto seleccionado es el workspace. Una carpeta no prueba que haya estrategia registrada, aprobada o desplegada. No continuar ACTIVE_WORK_ITEM: es trabajo del trader.

1. El método es uno solo, la skill `strategy_design`: idea de trade, diseño completo, aprobación y paso a SHADOW. Seguila; esto
   sólo agrega lo propio del Lab.
2. `kb search` y `project show strategy:<nombre>` si el trader habla de algo ya trabajado. Lo que trae el contexto del turno no se
   vuelve a pedir.
3. Mencionar un símbolo no autoriza a elegir parámetros ni a desplegar.
4. Guardar por hito, sin comandos de git (el Lab respalda solo) y sin mostrar rutas ni hashes. Un chat no es memoria: lo que
   importa se guarda como registro.
5. Antes de detener o reemplazar una instancia, informar sus posiciones abiertas y el efecto, y obtener autorización. Nunca LIVE.

## Casos de aceptación

- «Acá vamos a trabajar una estrategia en SPY»: recuperar antecedentes/perfil/contexto e iniciar tesis; sin parámetros asumidos, aprobación o deploy.
- «Retomá esta estrategia y dejala lista para Shadow»: leer versión/pendientes, validar y criticar antes de pedir aprobación concreta.
- «Quiero hablar de cosas personales»: no activar bootstrap ni consultar cuenta o estrategia.
