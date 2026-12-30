import json
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path


INSPECTOR = Path(__file__).resolve().parents[1] / "script" / "inspect-node-package.py"
UNIT = "Unit_0/Unit.xml"
XSI_TYPE = "{http://www.w3.org/2001/XMLSchema-instance}type"


class InspectNodePackageTest(unittest.TestCase):
    def inspect(self, contents, *, settings=False):
        xml = f'<Unit xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">{contents}</Unit>'
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            package = root / "package.lgp"
            unpacked = root / "unpacked"
            unit = unpacked / UNIT
            unit.parent.mkdir(parents=True)
            unit.write_bytes(xml.encode())
            with zipfile.ZipFile(package, "w") as archive:
                archive.write(unit, UNIT)
            result = subprocess.run(
                [sys.executable, "-B", str(INSPECTOR), str(package), str(unpacked),
                 *(["--settings"] if settings else [])],
                capture_output=True, check=True, text=True,
            )
        return json.loads(result.stdout)

    def test_reads_component_only_nodes_and_vendor_identity(self):
        result = self.inspect("""
          <Vendors>
            <Item Guid="LoopVendor"><Vendor BaseNodeGuid="body"/></Item>
            <Item><Vendor DerivedComponentVendorGuid="reference-vendor" BaseNodeGuid="source"/></Item>
          </Vendors>
          <WorkFlow><Nodes>
            <Item Guid="loop" VendorGuid="loop-class">
              <Component xsi:type="TBGLoopComponent" ReferencedVendorGuid="loopvendor"/>
            </Item>
            <Item Guid="reference" VendorGuid="reference-class">
              <Component xsi:type="TBGReferenceNodeComponent" ReferencedVendorGuid="reference-vendor"/>
            </Item>
            <Item Guid="custom" VendorGuid="custom-vendor">
              <Component><Engine xsi:type="TBGCustomModelComponentEngine" Mode="Strict"/></Component>
            </Item>
          </Nodes></WorkFlow>
        """)
        loop, ref, custom = result["nodes"]
        self.assertEqual(loop["type"], "TBGLoopComponent")
        self.assertEqual(loop["component"][XSI_TYPE], "TBGLoopComponent")
        self.assertEqual(loop["engine"], {})
        self.assertEqual(loop["vendor_guid"], "loop-class")
        self.assertEqual(loop["referenced_vendor_guid"], "loopvendor")
        self.assertEqual(loop["base_node_guid"], "body")
        self.assertEqual(ref["type"], "TBGReferenceNodeComponent")
        self.assertEqual(ref["base_node_guid"], "source")
        self.assertEqual(custom["type"], "TBGCustomModelComponentEngine")
        self.assertEqual(custom["vendor_guid"], "custom-vendor")
        self.assertEqual(custom["engine"], {XSI_TYPE: "TBGCustomModelComponentEngine", "Mode": "Strict"})
        self.assertNotIn("base_node_guid", custom)

    def test_reads_typed_ports_and_service_links_with_settings(self):
        result = self.inspect("""
          <WorkFlow>
            <Nodes><Item Guid="node"><OutputPorts>
              <Item Name="DataSource" Guid="port0"/><Item Name="Coefficients" Guid="port1"/>
            </OutputPorts><Component><Engine xsi:type="TBGNode"><Code>return 1</Code></Engine>
              <OutputSockets><Item Name="Coefficients" Guid="port1">
                <Socket><DataSource><ColumnDefs><Item Name="Y" DataType="dtFloat"/></ColumnDefs>
                </DataSource></Socket>
              </Item></OutputSockets>
            </Component></Item></Nodes>
            <ServiceNodes><Item Guid="builtin"><Component xsi:type="TBGModelVariablesComponentEngine"/>
              <OutputPorts><Item Name="UserVariables" Guid="mode"/></OutputPorts>
            </Item></ServiceNodes>
            <ServiceLinks><Item>
              <SourcePort NodeGuid="builtin" PortGuid="mode"/>
              <TargetPort NodeGuid="node" PortGuid="vars"/>
            </Item></ServiceLinks>
          </WorkFlow>
        """, settings=True)
        node, = result["nodes"]
        self.assertEqual([port["attributes"]["Guid"] for port in node["ports"]], ["port0", "port1"])
        self.assertEqual(node["output_schemas"][0]["columns"], [{"Name": "Y", "DataType": "dtFloat"}])
        self.assertEqual(node["engine_children"][0]["text"], "return 1")
        self.assertEqual(result["service_nodes"][0]["id"], "builtin")
        self.assertEqual(result["service_links"][0]["source"], {"NodeGuid": "builtin", "PortGuid": "mode"})
        self.assertEqual(result["links"], [])

    def test_reads_nested_graphs_and_boundary_links_by_scope(self):
        result = self.inspect("""
          <WorkFlow><Nodes>
            <Item Guid="model">
              <Component><Engine xsi:type="TBGModelGenericComponentEngine">
                <ModelUnit><WorkFlow>
                  <Nodes>
                    <Item Guid="model">
                      <Component><Engine xsi:type="TBGModelGenericComponentEngine">
                        <ModelUnit><WorkFlow/></ModelUnit>
                      </Engine></Component>
                    </Item>
                    <Item Guid="calculator"><Component><Engine xsi:type="TBGCalcData"/></Component></Item>
                  </Nodes>
                  <ServiceNodes>
                    <Item Guid="input">
                      <OutputPorts><Item Name="Params" Guid="params"/></OutputPorts>
                      <Component xsi:type="TBGModelInputComponent"/>
                    </Item>
                    <Item Guid="output">
                      <InputPorts><Item Name="Answers" Guid="answers"/></InputPorts>
                      <Component xsi:type="TBGModelOutputComponent"/>
                    </Item>
                  </ServiceNodes>
                  <Links><Item>
                    <SourcePort NodeGuid="calculator" PortGuid="result"/>
                    <TargetPort NodeGuid="output" PortGuid="answers"/>
                  </Item></Links>
                  <ServiceLinks><Item>
                    <SourcePort NodeGuid="input" PortGuid="params"/>
                    <TargetPort NodeGuid="calculator" PortGuid="variables"/>
                  </Item></ServiceLinks>
                </WorkFlow></ModelUnit>
              </Engine></Component>
            </Item>
          </Nodes></WorkFlow>
        """)
        outer, inner, leaf = (f"{UNIT}:{index}" for index in range(3))
        self.assertEqual([(node["scope"], node["id"]) for node in result["nodes"]],
                         [(outer, "model"), (inner, "model"), (inner, "calculator")])
        self.assertEqual(result["links"], [{
            "scope": inner, "source": {"NodeGuid": "calculator", "PortGuid": "result"},
            "target": {"NodeGuid": "output", "PortGuid": "answers"},
        }])
        model, nested_model = result["model_units"]
        self.assertEqual((model["parent_scope"], model["owner_node_id"], model["scope"]),
                         (outer, "model", inner))
        self.assertEqual((nested_model["parent_scope"], nested_model["owner_node_id"], nested_model["scope"]),
                         (inner, "model", leaf))
        input_node, output_node = model["service_nodes"]
        self.assertEqual((input_node["scope"], input_node["type"], input_node["outputs"]),
                         (inner, "TBGModelInputComponent", {"params": "Params"}))
        self.assertEqual((output_node["scope"], output_node["type"], output_node["inputs"]),
                         (inner, "TBGModelOutputComponent", {"answers": "Answers"}))
        self.assertEqual(model["service_links"], [{
            "scope": inner, "source": {"NodeGuid": "input", "PortGuid": "params"},
            "target": {"NodeGuid": "calculator", "PortGuid": "variables"},
        }])

    def test_partial_service_records_preserve_readability_of_the_flat_graph(self):
        result = self.inspect("""
          <WorkFlow><Nodes>
            <Item Guid="model">
              <Component><Engine xsi:type="TBGModelGenericComponentEngine">
                <ModelUnit><WorkFlow>
                  <ServiceNodes><Item __baseGuid="input" __deleted="true"/></ServiceNodes>
                  <ServiceLinks><Item __baseGuid="link" __deleted="true"/></ServiceLinks>
                </WorkFlow></ModelUnit>
              </Engine></Component>
            </Item>
          </Nodes></WorkFlow>
        """)
        (model,) = result["nodes"]
        self.assertEqual(model, {
            "scope": f"{UNIT}:0", "id": "model", "type": "TBGModelGenericComponentEngine",
            "engine": {XSI_TYPE: "TBGModelGenericComponentEngine"},
            "columns": [], "output_columns": [], "output_autosync": False, "inputs": {}, "outputs": {},
            "control_ports": [], "control_sockets": [], "property_bindings": [], "variables": [],
        })
        self.assertEqual(result["links"], [])
        (inner,) = result["model_units"]
        (delta,) = inner["service_nodes"]
        self.assertIsNone(delta["id"])
        self.assertIsNone(delta["type"])
        self.assertEqual(inner["service_links"], [{"scope": f"{UNIT}:1", "source": {}, "target": {}}])

    def test_reads_saved_csv_input_schema_and_rest_component_settings(self):
        result = self.inspect("""
          <WorkFlow><Nodes>
            <Item Guid="rest" VendorGuid="rest-vendor">
              <Component xsi:type="component.integration.RestRequest"
                UseResponseStub="true" ResponseStub="/user/response.json"/>
            </Item>
            <Item Guid="csv">
              <InputPorts><Item Name="DataSource" Guid="export-data"/></InputPorts>
              <Component>
                <InputSockets><Item Name="DataSource" Guid="export-data">
                  <Socket><DataSource><ColumnDefs><Item Name="Code" DataType="dtString"/></ColumnDefs>
                  </DataSource></Socket>
                </Item></InputSockets>
                <Engine xsi:type="TBGExportTextFile" DelimiterChar=";" LineEnding="leUnix"/>
              </Component>
            </Item>
          </Nodes><Links><Item>
            <SourcePort NodeGuid="rest" PortGuid="response"/>
            <TargetPort NodeGuid="csv" PortGuid="export-data"/>
          </Item></Links></WorkFlow>
        """, settings=True)
        rest, export = result["nodes"]
        self.assertEqual(rest["type"], "component.integration.RestRequest")
        self.assertEqual(rest["vendor_guid"], "rest-vendor")
        self.assertEqual(rest["component"]["ResponseStub"], "/user/response.json")
        self.assertEqual(export["engine"]["LineEnding"], "leUnix")
        self.assertEqual(export["input_schemas"], [{
            "socket": {"Name": "DataSource", "Guid": "export-data"},
            "columns": [{"Name": "Code", "DataType": "dtString"}],
        }])
