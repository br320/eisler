# USB-PD source — concept proposal

A compact USB Power Delivery source for a 6S LiPo, built on the footprint of a 30 × 30 flight controller.

## Outputs

| Contract | Voltage | Current | Notes |
|---|---|---|---|
| Default | 5 V | 3 A | always offered |
| PDO 2 | 9 V | 3 A | |
| PDO 3 | 15 V | 3 A | |
| PDO 4 | 20 V | 5 A | only with an e-marked cable |

## Architecture

```mermaid
flowchart LR
  bat([6S LiPo 8–25.2 V]) --> prot[Input protection]
  prot --> conv[4-switch buck-boost]
  conv --> port([USB-C port])
  pd[PD controller] -. I2C .-> conv
  pd <-- CC1 / CC2 --> port
```

The converter is controlled over I²C by the PD controller, which sets the output voltage after a contract is agreed.

## Assumptions

1. The pack is never discharged below **8 V** under load.
2. Ambient temperature does not exceed 45 °C inside the frame.
3. The owner did not ask for data lines; `D+` / `D−` are left unconnected.

> Every assumption above is recorded in the decision log and shown again at the gate.

## Calculation entry point

```js
const ripple = (vOut * (1 - vOut / vIn)) / (inductance * fSw);
```

Raw HTML in a document is shown as text, never executed: <script>alert("x")</script> <b>not bold</b>.

See the [KiCad file format reference](https://dev-docs.kicad.org/en/file-formats/) for the file layout.
