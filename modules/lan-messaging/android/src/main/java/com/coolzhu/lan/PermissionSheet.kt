package com.coolzhu.lan

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import org.json.JSONObject

@Composable
internal fun PermissionSheet(m:ChatModel,r:JSONObject,agent:JSONObject,close:()->Unit){
    val actor=agent.txt("actor")
    val binding=m.host(actor)
    val key=r.getLong("epoch")
    var selection by remember(key){mutableStateOf<String?>(null)}
    val selected=r.rows("members").firstOrNull { it.txt("device")==selection }
    val allow=selection?.let { !r.hasGrant(it,actor) } ?: false
    val caption=if(allow)"允许" else "撤销"
    AlertDialog(onDismissRequest=close, title={Text("委派给 "+agent.txt("label"))},text={
        Column(Modifier.verticalScroll(rememberScrollState()),verticalArrangement=Arrangement.spacedBy(8.dp)){
            Small("工作区 "+binding?.txt("workspace")+" · 只能申请文字任务，仍需执行端批准。")
            if(selected==null) {
                r.rows("members").filter{it.txt("role")!="agent"}.forEach { user->
                    val device=user.txt("device")
                    val has=r.hasGrant(device,actor)
                    OutlinedButton(enabled=m.live&&(has||binding?.optBoolean("active")==true),
                        onClick={selection=device},modifier=Modifier.fillMaxWidth()){
                        Text((if(has)"撤销 · " else "允许 · ")+user.txt("label")+" · "+device.take(8))
                    }
                }
            }else{
                Text(caption+" · "+selected.txt("label"))
                Small(selected.txt("device").fingerprint())
                Small("会话版本会更新。旧版的待执行请求失效，撤销将关闭原协作链的查证权限。")
            }
        }
    },confirmButton={
        if(selected!=null)Button(enabled=m.live,onClick={m.grant(r,selected.txt("device"),actor,allow);close()}){
            Text("确认"+caption)
        }
    },dismissButton={TextButton(onClick={if(selected==null)close()else selection=null}){Text("返回")}})
}
